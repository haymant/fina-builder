import { beforeEach, describe, expect, it, vi } from 'vitest'

const callTool = vi.hoisted(() => vi.fn())
const invoke = vi.hoisted(() => vi.fn())
const convertFileSrc = vi.hoisted(() => vi.fn())
vi.mock('../../../api/nipTransport', () => ({ nip: { callTool } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, convertFileSrc }))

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

describe('videoApi.mediaUrl', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  })

  it('resolves only through the desktop managed-file command and converts the returned canonical path', async () => {
    vi.mocked(invoke).mockResolvedValue('/managed/media/job/render.mp4')
    vi.mocked(convertFileSrc).mockReturnValue('asset://localhost/managed/media/job/render.mp4')

    const url = await videoApi.mediaUrl('job/render.mp4')

    expect(invoke).toHaveBeenCalledWith('nip_media_file', { relativePath: 'job/render.mp4' })
    expect(convertFileSrc).toHaveBeenCalledWith('/managed/media/job/render.mp4')
    expect(url).toBe('asset://localhost/managed/media/job/render.mp4')
  })
})

describe('fina video producer MCP contracts', () => {
  beforeEach(() => { vi.resetAllMocks(); vi.mocked(nip.callTool).mockResolvedValue({}) })
  it('sends exact immutable refs and schemas for timeline, QA, profile, export and job operations', async () => {
    const timeline = { id: 'edl-7', revision: 4 }
    const report = { id: 'qa-9', revision: 3 }
    const project = { id: 'project-2', revision: 6 }
    await videoApi.renderLinkZag([{ spec_id: 'spec-1', revision: 2 }], 'full', false)
    expect(nip.callTool).toHaveBeenLastCalledWith('render_video_linkzag', { visual_specs: [{ spec_id: 'spec-1', revision: 2 }], capture_mode: 'full', narrate: false })
    await videoApi.buildTimeline({ project_ref: project, episode_ref: { id: 'ep-1', revision: 2 }, storyboard_ref: { id: 'story-1', revision: 5 }, output_profile_id: 'preview', video_tracks: [], gap_policy: 'block', request_id: 'timeline-r1' })
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_timeline_build', expect.objectContaining({ project_ref: project, request_id: 'timeline-r1' }))
    await videoApi.getTimelineEdl(timeline)
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_timeline_get', { timeline_ref: timeline })
    await videoApi.listTimelineEdls(project, 17)
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_timeline_list', { project_ref: project, limit: 17 })
    await videoApi.runQa(timeline.id, timeline.revision, 'qa-preview', 'qa-req')
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_qa_run', { timeline_ref: timeline, qa_profile_id: 'qa-preview', request_id: 'qa-req' })
    await videoApi.getQaReportByRef(report)
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_qa_get', { report_ref: report })
    vi.mocked(nip.callTool).mockResolvedValueOnce([{ profile_ref: { id: 'h264', revision: 1 }, purpose: 'preview' }])
    await videoApi.listExportProfiles('preview')
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_export_profiles_list', { purpose: 'preview' })
    await videoApi.exportPreflight(timeline, report, 'h264')
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_export_preflight', { timeline_ref: timeline, qa_report_ref: report, export_profile_id: 'h264' })
    await videoApi.exportStart(timeline, report, 'h264', 'export-req')
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_export_start', { timeline_ref: timeline, qa_report_ref: report, export_profile_id: 'h264', request_id: 'export-req' })
    await videoApi.getFinaExportManifest({ id: 'manifest-1', revision: 8 })
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_export_get', { manifest_ref: { id: 'manifest-1', revision: 8 } })
    await videoApi.listExportHistory(project, 25)
    expect(nip.callTool).toHaveBeenLastCalledWith('fina_video_export_list', { project_ref: project, limit: 25 })
    await videoApi.cancelJob('job-cancel')
    expect(nip.callTool).toHaveBeenLastCalledWith('cancel_video_job', { job_id: 'job-cancel' })
    await videoApi.retryJob('job-retry')
    expect(nip.callTool).toHaveBeenLastCalledWith('retry_video_job', { job_id: 'job-retry' })
  })
})

describe('Comfy Qwen3-TTS host and canonical cue contracts', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  })

  it('checks readiness and generates narration only through the trusted Tauri bridge', async () => {
    const status = { ready: true, provider: 'comfyui-qwen3-tts', model: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice', voiceId: 'Ryan', detail: 'Ready' }
    const artifact = { relativePath: 'audio/qwen3_tts/run/speech.flac', contentHash: 'abcd', sourceTextHash: 'sha256:1234', byteSize: 10, durationMs: 1250, sampleCount: 30000, sampleRate: 24000, channels: 1, provider: 'comfyui-qwen3-tts', workflowId: 'qwen3_tts_local', model: status.model, voiceId: 'Ryan', language: 'English', precision: 'fp32' }
    vi.mocked(invoke).mockResolvedValueOnce(status).mockResolvedValueOnce(artifact)

    await expect(videoApi.comfyTtsStatus()).resolves.toEqual(status)
    await expect(videoApi.generateComfyTts('Saved scene script')).resolves.toEqual(artifact)
    expect(invoke).toHaveBeenNthCalledWith(1, 'nip_comfy_tts_status')
    expect(invoke).toHaveBeenNthCalledWith(2, 'nip_comfy_tts_generate', { text: 'Saved scene script' })
  })

  it('uses exact persisted scene and canonical cue tool arguments for registration and readback', async () => {
    const scene = { scene_id: 'scene-1', storyboard_id: 'story-1', revision: 2, ordinal: 0, purpose: 'Hook', narration_text: 'Persisted narration', visual_intent: null, duration_ms: 5000, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
    const cue = { cue_id: 'cue-1', revision: 1, project_id: 'project-1', project_revision: 1, episode_id: 'episode-1', episode_revision: 1, storyboard_id: 'story-1', storyboard_revision: 1, scene_id: 'scene-1', scene_revision: 2, asset_id: 'audio-1', asset_revision: 1, source_text: 'Persisted narration', source_text_hash: 'sha256:1234', voice_id: 'Ryan', provider: 'comfyui-qwen3-tts', production_metadata: { workflow_id: 'qwen3_tts_local', model: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice' }, duration_ms: 1250, sample_count: 30000, sample_rate: 24000, channels: 1, evidence: [], created_at: '2026-01-01T00:00:00Z' }
    vi.mocked(nip.callTool).mockResolvedValue({})

    await videoApi.getScene('scene-1')
    expect(nip.callTool).toHaveBeenLastCalledWith('get_video_scene', { scene_id: 'scene-1' })
    await videoApi.registerAudioCue(cue)
    expect(nip.callTool).toHaveBeenLastCalledWith('register_video_audio_cue', { cue })
    vi.mocked(nip.callTool).mockResolvedValueOnce(cue)
    await videoApi.getAudioCue('cue-1', 1)
    expect(nip.callTool).toHaveBeenLastCalledWith('get_video_audio_cue', { cue_id: 'cue-1', revision: 1 })
    await videoApi.listAudioCues('story-1', 1, 200)
    expect(nip.callTool).toHaveBeenLastCalledWith('list_video_audio_cues', { storyboard_id: 'story-1', storyboard_revision: 1, limit: 200 })
    expect(scene.narration_text).toBe('Persisted narration')
  })
})
