#!/usr/bin/env node
/**
 * Generate one local ComfyUI Qwen3-TTS clip per demo cue and write the manifest
 * consumed by skills/playwright-demo/scripts/export-demo.mjs --no-synthesize.
 * No hosted speech service is used by this helper.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const RENDERER = join(REPO_ROOT, 'modules', 'comfy', 'scripts', 'render.py')
const DEFAULT_MODEL = 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice'
const DEFAULT_SERVER = process.env.DEMO_QWEN_SERVER ?? 'http://127.0.0.1:8188'
const DEFAULT_INSTRUCT = 'Clear, warm product tutorial narration at a natural, slightly brisk pace.'

function usage() {
  console.log(`Usage: node playwright/skills/demo/scripts/demo-narration-qwen-local.mjs --script <cues.txt> --out <narration-dir> [options]

Options:
  --script <path>       One narration cue per line (required)
  --out <dir>           Directory for cue-XX.flac and narration.json (required)
  --server <url>        Local ComfyUI server (default: ${DEFAULT_SERVER})
  --speaker <name>       Qwen preset voice (default: Ryan)
  --language <name>      Speech language (default: English)
  --instruct <text>      Voice delivery style
  --precision <dtype>    Model precision (default: fp32; recommended for Apple MPS)
  --timeout <seconds>   Per-cue ComfyUI timeout (default: 600)
`)
}

function parseArgs(argv) {
  const args = {
    server: DEFAULT_SERVER,
    speaker: process.env.DEMO_QWEN_SPEAKER ?? 'Ryan',
    language: 'English',
    instruct: DEFAULT_INSTRUCT,
    precision: 'fp32',
    timeout: 600,
  }
  const allowed = new Set(['script', 'out', 'server', 'speaker', 'language', 'instruct', 'precision', 'timeout'])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { ...args, help: true }
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`)
    const key = arg.slice(2)
    if (!allowed.has(key)) throw new Error(`Unknown option: ${arg}`)
    const value = argv[i + 1]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`)
    args[key] = key === 'timeout' ? Number.parseInt(value, 10) : value
    i += 1
  }
  if (!args.script || !args.out) throw new Error('Both --script and --out are required')
  if (!Number.isFinite(args.timeout) || args.timeout < 1) throw new Error('--timeout must be a positive number')
  return args
}

function readCues(path) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
}

function measureDuration(path) {
  const result = spawnSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path,
  ], { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(`ffprobe could not read ${path}: ${result.stderr ?? result.error?.message ?? 'unknown error'}`)
  }
  const seconds = Number.parseFloat(result.stdout.trim())
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`Invalid audio duration for ${path}`)
  return Number(seconds.toFixed(3))
}

function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    usage()
    process.exitCode = 1
    return
  }
  if (args.help) return usage()

  const script = resolve(args.script)
  const outDir = resolve(args.out)
  const cues = readCues(script)
  if (!cues.length) throw new Error(`No narration cues found in ${script}`)
  mkdirSync(outDir, { recursive: true })

  const python = process.env.PYTHON_BIN ?? 'python3'
  const width = Math.max(2, String(cues.length).length)
  const manifest = {
    voice: `qwen-local-${String(args.speaker).toLowerCase()}`,
    voiceId: args.speaker,
    engine: 'ComfyUI Qwen3-TTS local',
    model: DEFAULT_MODEL,
    precision: args.precision,
    language: args.language,
    instruction: args.instruct,
    script: script.split('/').at(-1),
    cues: [],
  }

  console.log(`Local narrator: ${args.speaker} · ${args.precision} · ${args.server}`)
  console.log(`Script: ${script} (${cues.length} cues)`)
  console.log(`Output: ${outDir}`)

  for (const [index, text] of cues.entries()) {
    const file = `cue-${String(index + 1).padStart(width, '0')}.flac`
    const output = join(outDir, file)
    const result = spawnSync(python, [
      RENDERER,
      'tts', '--prompt', text,
      '--server', args.server,
      '--speaker', args.speaker,
      '--language', args.language,
      '--instruct', args.instruct,
      '--precision', args.precision,
      '--timeout', String(args.timeout),
      '--output', output,
    ], { cwd: REPO_ROOT, stdio: 'inherit' })
    if (result.error) throw new Error(`Unable to run ${python}: ${result.error.message}`)
    if (result.status !== 0) throw new Error(`Local Qwen3-TTS failed on cue ${index + 1}; no silent fallback was attempted.`)
    const durationSeconds = measureDuration(output)
    manifest.cues.push({ index: index + 1, text, file, durationSeconds })
    console.log(`${String(index + 1).padStart(width)} ${durationSeconds.toFixed(2)}s ${file}`)
  }

  const manifestPath = join(outDir, 'narration.json')
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`Wrote ${manifestPath}`)
}

main()
