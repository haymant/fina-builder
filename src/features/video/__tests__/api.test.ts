import { beforeEach, describe, expect, it, vi } from 'vitest'

const callTool = vi.hoisted(() => vi.fn())
vi.mock('../../../api/nipTransport', () => ({ nip: { callTool } }))

import { nip } from '../../../api/nipTransport'
import { videoApi } from '../api'
import { exactClaimEvidenceForEvent } from '../claim-selection'

const eventText = 'Summary only'
const transcriptText = '😀 Gold rose after the announcement.'

describe('videoApi.getEvent', () => {
  beforeEach(() => vi.resetAllMocks())

  it('unwraps the real get_event envelope and retains transcript text for Unicode-scalar offsets', async () => {
    vi.mocked(nip.callTool).mockResolvedValue({
      event: {
        event_id: 'event-1', source_id: 'wire', source_native_id: 'native-1',
        canonical_url: null, content_hash: 'hash', content_text: eventText,
      },
      title: 'Market update',
      transcript: { transcript_text: transcriptText },
    })

    const event = await videoApi.getEvent('event-1')
    expect(event.event_id).toBe('event-1')
    expect(event.content_text).toBe(eventText)
    expect(event.transcript_text).toBe(transcriptText)
    expect(nip.callTool).toHaveBeenCalledWith('get_event', { event_id: 'event-1' })

    // The leading emoji occupies one Rust/Unicode-scalar offset, not two JS UTF-16 units.
    expect(exactClaimEvidenceForEvent(event, [{
      event_id: 'event-1', quote: 'Gold', start_offset: 2, end_offset: 6,
    }])).toHaveLength(1)
    expect(exactClaimEvidenceForEvent(event, [{
      event_id: 'event-1', quote: 'Gold', start_offset: 3, end_offset: 7,
    }])).toHaveLength(0)
  })
})
