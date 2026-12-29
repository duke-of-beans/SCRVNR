#!/usr/bin/env python3
"""Read one SCRVNR scene draft aloud and save it as an audio file.

The point is not voice cloning. A scene read in any clear voice makes a fake
or off-voice line stand out by ear, the way it does when a table read catches
what the page hides. This script takes one scene file, sends its speakable
text to a local text-to-speech engine, and writes a WAV plus a JSON sidecar.

Engine order (first one that runs wins):

  1. neutts      - neutts-mini-1 (NeuTTS Air), the open TTS the order names as
                   the first try. Needs the `neutts` package, model weights,
                   and a short reference clip. Falls through when any of those
                   are absent.
  2. piper       - fast local neural TTS via the `piper` CLI and an .onnx voice.
  3. espeak      - espeak-ng (or espeak), a robotic but intelligible fallback
                   that needs no reference clip and no model download.
  4. say         - macOS built-in voice.
  5. mock        - writes a tone WAV; only for tests and pipeline checks.

Dependency-free except for the optional engine that actually runs. Nothing in
this file imports neutts, numpy or torch until that engine is selected.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

DEFAULT_MODEL = os.environ.get("SCENE_READER_MODEL", "neuphonic/neutts-mini-1")
DEFAULT_CODEC = os.environ.get("SCENE_READER_CODEC", "neuphonic/neucodec")
DEFAULT_SAMPLE_RATE = 24000

SCENE_SLUG = re.compile(r"^(?:scene\s+\d+|int\.|ext\.|#)", re.IGNORECASE)
SPEAKER_LABEL = re.compile(r"^[A-Z][A-Z0-9 _.'-]{1,30}:\s*")
MARKDOWN = (
    (re.compile(r"^\s*>\s?"), ""),
    (re.compile(r"^\s*[-*+]\s+"), ""),
    (re.compile(r"(\*\*|__)(.*?)\1"), r"\2"),
    (re.compile(r"(\*|_)(.*?)\1"), r"\2"),
    (re.compile(r"`([^`]*)`"), r"\1"),
)


class EngineUnavailable(RuntimeError):
    """The engine is not installed or cannot run in this environment."""


class SynthesisError(RuntimeError):
    """The engine is present but the synthesis call failed."""


def clean_scene_text(raw: str) -> str:
    """Turn a Markdown scene draft into speakable text.

    Drops scene slugs and fences, removes Markdown emphasis and speaker labels,
    and collapses runs of blank lines. Dialogue is kept; the cue name is not.
    """
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        if end != -1:
            text = text[end + 4 :]

    out = []
    in_fence = False
    for line in text.split("\n"):
        if re.match(r"^\s*(```|~~~)", line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        stripped = line.strip()
        if not stripped:
            out.append("")
            continue
        if SCENE_SLUG.match(stripped):
            continue
        for pattern, repl in MARKDOWN:
            stripped = pattern.sub(repl, stripped)
        stripped = SPEAKER_LABEL.sub("", stripped)
        if stripped:
            out.append(stripped)

    joined = "\n".join(out)
    joined = re.sub(r"\n{3,}", "\n\n", joined).strip()
    return joined


def word_count(text: str) -> int:
    return len(re.findall(r"[A-Za-z0-9'\u2019-]+", text))


def write_wav(path: Path, samples, sample_rate: int = DEFAULT_SAMPLE_RATE) -> None:
    """Write mono 16-bit PCM samples (an iterable of ints) to a WAV file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        frames = bytearray()
        for sample in samples:
            value = int(max(-32768, min(32767, sample)))
            frames += value.to_bytes(2, "little", signed=True)
        wav.writeframes(bytes(frames))


def wav_info(path: Path) -> dict:
    with wave.open(str(path), "rb") as wav:
        frames = wav.getnframes()
        rate = wav.getframerate()
        return {
            "sample_rate": rate,
            "frames": frames,
            "duration_seconds": round(frames / rate, 3) if rate else 0.0,
        }


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def detect_engines() -> list[str]:
    """Return installed engines in preference order. Mock is opt-in only."""
    found = []
    if importlib.util.find_spec("neutts") is not None:
        found.append("neutts")
    if shutil.which("piper") or importlib.util.find_spec("piper_tts") is not None:
        found.append("piper")
    if shutil.which("espeak-ng") or shutil.which("espeak"):
        found.append("espeak")
    if sys.platform == "darwin" and shutil.which("say"):
        found.append("say")
    return found


def _to_int16(audio) -> list[int]:
    import numpy as np

    if hasattr(audio, "detach"):
        audio = audio.detach().cpu().numpy()
    array = np.asarray(audio, dtype=np.float32).squeeze()
    if array.ndim > 1:
        array = array[0]
    if array.size and float(np.max(np.abs(array))) > 1.5:
        clipped = np.clip(array, -32768, 32767).astype(np.int16)
    else:
        clipped = (np.clip(array, -1.0, 1.0) * 32767).astype(np.int16)
    return clipped.tolist()


def _load_neutts_class():
    try:
        import neutts
    except Exception as exc:  # pragma: no cover - depends on host install
        raise EngineUnavailable(f"import neutts failed: {exc}") from exc
    for name in ("NeuTTS", "NeuTTSAir"):
        cls = getattr(neutts, name, None)
        if cls is not None:
            return cls
    raise EngineUnavailable("neutts is installed but exposes neither NeuTTS nor NeuTTSAir")


def synthesize_neutts(text, out, model=DEFAULT_MODEL, device="cpu", codec=DEFAULT_CODEC,
                      ref_audio=None, ref_text=None, sample_rate=DEFAULT_SAMPLE_RATE):
    if not ref_audio:
        raise EngineUnavailable("neutts needs --ref-audio (a 3-15s clip of the target voice)")
    if not Path(ref_audio).exists():
        raise EngineUnavailable(f"reference clip not found: {ref_audio}")

    cls = _load_neutts_class()
    try:
        tts = cls(
            backbone_repo=model,
            backbone_device=device,
            codec_repo=codec,
            codec_device=device,
        )
        ref_codes = tts.encode_reference(str(ref_audio))
        audio = tts.infer(text, ref_codes, ref_text or "")
    except Exception as exc:  # pragma: no cover - model/weights dependent
        raise SynthesisError(f"neutts inference failed: {exc}") from exc

    write_wav(out, _to_int16(audio), sample_rate)
    return {"model": model, "device": device, "reference_audio": ref_audio}


def synthesize_piper(text, out, piper_model=None, download=False,
                     sample_rate=DEFAULT_SAMPLE_RATE):
    """Run Piper, either the `piper` binary with an .onnx file or the
    `piper_tts` module with a voice name such as en_US-lessac-medium."""
    binary = shutil.which("piper")
    module = importlib.util.find_spec("piper_tts") is not None
    if not binary and not module:
        raise EngineUnavailable("piper is not installed (no piper binary, no piper_tts module)")
    if not piper_model:
        raise EngineUnavailable(
            "piper needs --piper-model (a voice name like en_US-lessac-medium, or an .onnx path)"
        )

    out.parent.mkdir(parents=True, exist_ok=True)
    if piper_model.endswith(".onnx"):
        if not Path(piper_model).exists():
            raise EngineUnavailable(f"piper voice not found: {piper_model}")
        if not binary:
            raise EngineUnavailable("the piper binary is needed to load a local .onnx file")
        command = [binary, "--model", piper_model, "--output_file", str(out)]
        run_input = text.encode("utf-8")
        details = {"model": piper_model, "voice": Path(piper_model).stem}
    else:
        data_dir = out.parent / ".piper-voices"
        data_dir.mkdir(parents=True, exist_ok=True)
        if module:
            if download:
                try:
                    subprocess.run(
                        [sys.executable, "-m", "piper_tts.download_voices", piper_model,
                         "--data-dir", str(data_dir)],
                        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    )
                except subprocess.CalledProcessError as exc:
                    message = exc.stderr.decode("utf-8", "replace").strip()
                    raise SynthesisError(f"piper voice download failed: {message}") from exc
            command = [sys.executable, "-m", "piper_tts", "-m", piper_model,
                       "-f", str(out), "--data-dir", str(data_dir), "--", text]
        else:
            command = [binary, "-m", piper_model, "-f", str(out), "--", text]
        run_input = None
        details = {"model": piper_model, "voice": piper_model, "data_dir": str(data_dir)}

    try:
        subprocess.run(command, input=run_input, check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as exc:
        message = exc.stderr.decode("utf-8", "replace").strip()
        raise SynthesisError(f"piper failed: {message}") from exc
    return details


def synthesize_espeak(text, out, voice="en-us", sample_rate=DEFAULT_SAMPLE_RATE):
    binary = shutil.which("espeak-ng") or shutil.which("espeak")
    if not binary:
        raise EngineUnavailable("neither espeak-ng nor espeak is on PATH")
    command = [binary, "-w", str(out), "-v", voice, text]
    try:
        subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as exc:
        message = exc.stderr.decode("utf-8", "replace").strip()
        raise SynthesisError(f"espeak failed: {message}") from exc
    return {"voice": voice}


def synthesize_say(text, out, voice=None, sample_rate=DEFAULT_SAMPLE_RATE):
    binary = shutil.which("say")
    if not binary:
        raise EngineUnavailable("say is not on PATH (macOS only)")
    command = [binary, "-o", str(out), "--data-format=LEI16@22050"]
    if voice:
        command += ["-v", voice]
    command.append(text)
    try:
        subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as exc:
        message = exc.stderr.decode("utf-8", "replace").strip()
        raise SynthesisError(f"say failed: {message}") from exc
    return {"voice": voice or "system default"}


def synthesize_mock(text, out, sample_rate=DEFAULT_SAMPLE_RATE):
    """Emit a short tone so tests can prove the file-writing path offline."""
    import math

    seconds = max(0.25, min(2.0, word_count(text) / 120.0))
    total = int(sample_rate * seconds)
    samples = []
    for i in range(total):
        envelope = min(1.0, i / 240.0, (total - i) / 240.0)
        value = int(6000 * envelope * math.sin(2 * math.pi * 220 * i / sample_rate))
        samples.append(value)
    write_wav(out, samples, sample_rate)
    return {"engine": "mock", "note": "tone only, not speech"}


def build_metadata(scene_path, out_path, engine, text, details, attempts):
    info = wav_info(out_path)
    return {
        "scene": str(scene_path),
        "output": str(out_path),
        "engine": engine,
        "details": details,
        "words": word_count(text),
        "characters": len(text),
        "sample_rate": info["sample_rate"],
        "duration_seconds": info["duration_seconds"],
        "sha256": sha256_file(out_path),
        "attempts": attempts,
    }


def render(scene_path, out_path, engine="auto", allow_fallback=True, **options):
    """Synthesize one scene. Returns the metadata dict for the run.

    Raises EngineUnavailable when no engine can run. Each failed engine is kept
    in `attempts` so the sidecar records why the fallback happened.
    """
    scene_path = Path(scene_path)
    out_path = Path(out_path)
    raw = scene_path.read_text(encoding="utf-8")
    text = clean_scene_text(raw)
    if not text:
        raise SynthesisError(f"{scene_path} has no speakable text after cleanup")

    if engine == "auto":
        candidates = detect_engines()
    elif engine == "mock":
        candidates = ["mock"]
    else:
        candidates = [engine]

    if not candidates:
        raise EngineUnavailable(
            "no local TTS engine found (neutts, piper, espeak-ng, say); "
            "see docs/prototypes/README-wo-20261229-7caf47e7.md for install notes"
        )

    attempts = []
    for name in candidates:
        try:
            if name == "neutts":
                details = synthesize_neutts(
                    text, out_path,
                    model=options.get("model", DEFAULT_MODEL),
                    device=options.get("device", "cpu"),
                    codec=options.get("codec", DEFAULT_CODEC),
                    ref_audio=options.get("ref_audio"),
                    ref_text=options.get("ref_text"),
                    sample_rate=options.get("sample_rate", DEFAULT_SAMPLE_RATE),
                )
            elif name == "piper":
                details = synthesize_piper(
                    text, out_path,
                    piper_model=options.get("piper_model"),
                    download=options.get("piper_download", False),
                    sample_rate=options.get("sample_rate", DEFAULT_SAMPLE_RATE),
                )
            elif name == "espeak":
                details = synthesize_espeak(
                    text, out_path,
                    voice=options.get("voice", "en-us"),
                    sample_rate=options.get("sample_rate", DEFAULT_SAMPLE_RATE),
                )
            elif name == "say":
                details = synthesize_say(
                    text, out_path,
                    voice=options.get("voice"),
                    sample_rate=options.get("sample_rate", DEFAULT_SAMPLE_RATE),
                )
            elif name == "mock":
                details = synthesize_mock(
                    text, out_path,
                    sample_rate=options.get("sample_rate", DEFAULT_SAMPLE_RATE),
                )
            else:
                raise EngineUnavailable(f"unknown engine: {name}")
        except (EngineUnavailable, SynthesisError) as exc:
            attempts.append({"engine": name, "error": str(exc)})
            if not allow_fallback or len(candidates) == 1:
                raise
            continue

        metadata = build_metadata(scene_path, out_path, name, text, details, attempts)
        out_path.with_suffix(out_path.suffix + ".json").write_text(
            json.dumps(metadata, indent=2) + "\n", encoding="utf-8"
        )
        return metadata

    raise EngineUnavailable(
        "every engine failed: " + "; ".join(f"{a['engine']}: {a['error']}" for a in attempts)
    )


def install_notes() -> str:
    return (
        "Install one engine, then rerun:\n"
        "  neutts (first try):  pip install neutts\n"
        "    plus a reference clip: --ref-audio voice.wav --ref-text voice.txt\n"
        "    and the model id: --model <hf-repo> (default %s)\n"
        "  espeak fallback:     sudo apt-get install espeak-ng\n"
        "  piper fallback:      pip install piper-tts, download an .onnx voice,\n"
        "                       then --piper-model voice.onnx\n"
        "  offline pipeline:    --engine mock (tone only, not speech)\n"
        "\n"
        "No install is needed for --engine mock, which is what the tests use."
        % DEFAULT_MODEL
    )


def parse_args(argv):
    parser = argparse.ArgumentParser(description="Read one SCRVNR scene draft aloud.")
    parser.add_argument("scene", nargs="?", help="path to one scene text/Markdown file")
    parser.add_argument("-o", "--out", default=None,
                        help="output WAV (default: next to the scene, .wav)")
    parser.add_argument("--engine", default="auto",
                        choices=["auto", "neutts", "piper", "espeak", "say", "mock"])
    parser.add_argument("--model", default=DEFAULT_MODEL, help="NeuTTS backbone repo id")
    parser.add_argument("--codec", default=DEFAULT_CODEC, help="NeuTTS codec repo id")
    parser.add_argument("--device", default="cpu", choices=["cpu", "cuda", "mps"])
    parser.add_argument("--ref-audio", default=None, help="reference voice clip for neutts")
    parser.add_argument("--ref-text", default=None, help="transcript of the reference clip")
    parser.add_argument("--piper-model", default=None,
                        help="piper voice name (en_US-lessac-medium) or local .onnx file")
    parser.add_argument("--piper-download", action="store_true",
                        help="download the named piper voice before synthesizing")
    parser.add_argument("--voice", default=None, help="espeak voice (en-us) or macOS say voice")
    parser.add_argument("--sample-rate", type=int, default=DEFAULT_SAMPLE_RATE)
    parser.add_argument("--no-fallback", action="store_true",
                        help="fail on the first engine instead of falling through")
    parser.add_argument("--list-engines", action="store_true",
                        help="print installed engines and exit")
    parser.add_argument("--json", action="store_true", help="print metadata as JSON")
    parser.add_argument("--dry-run", action="store_true",
                        help="clean the scene and print the plan without synthesizing")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)

    if args.list_engines:
        found = detect_engines()
        print("\n".join(found) if found else "none (only --engine mock would run)")
        return 0

    if not args.scene:
        print("scene_reader: a scene path is required unless --list-engines is used",
              file=sys.stderr)
        return 2

    scene_path = Path(args.scene)
    if not scene_path.exists():
        print(f"scene_reader: no such scene: {scene_path}", file=sys.stderr)
        return 2

    text = clean_scene_text(scene_path.read_text(encoding="utf-8"))
    out_path = Path(args.out) if args.out else scene_path.with_suffix(".wav")

    if args.dry_run:
        print(json.dumps({
            "scene": str(scene_path),
            "output": str(out_path),
            "engine": args.engine,
            "installed": detect_engines(),
            "words": word_count(text),
            "characters": len(text),
            "text": text,
        }, indent=2))
        return 0

    try:
        metadata = render(
            scene_path, out_path,
            engine=args.engine,
            allow_fallback=not args.no_fallback,
            model=args.model,
            codec=args.codec,
            device=args.device,
            ref_audio=args.ref_audio,
            ref_text=args.ref_text,
            piper_model=args.piper_model,
            piper_download=args.piper_download,
            voice=args.voice or "en-us",
            sample_rate=args.sample_rate,
        )
    except (EngineUnavailable, SynthesisError) as exc:
        print(f"scene_reader: {exc}", file=sys.stderr)
        print("", file=sys.stderr)
        print(install_notes(), file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(metadata, indent=2))
    else:
        print(
            f"{metadata['scene']} -> {metadata['output']} "
            f"({metadata['engine']}, {metadata['words']} words, "
            f"{metadata['duration_seconds']}s)"
        )
        for attempt in metadata["attempts"]:
            print(f"  fell back from {attempt['engine']}: {attempt['error']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
