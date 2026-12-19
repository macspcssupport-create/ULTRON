---
name: video-editing
description: Edit video and audio with ffmpeg - trim, join, 9:16 for Shorts/Reels/TikTok, resize, speed, text, subtitles, music, extract audio, compress for Discord, GIFs, thumbnails. Use when the user asks to edit, convert, compress or clip a video.
---

# Video editing with ffmpeg

## Ground rules
- Check ffmpeg is installed: `ffmpeg -version`. If missing on Windows: `winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements`, then open a new shell (or use the full path under `%LOCALAPPDATA%\Microsoft\WinGet\Packages`).
- **Never overwrite the original.** Write to a new file next to it: `name-edit.mp4`, `name-9x16.mp4`, etc.
- Probe first: `ffprobe -v error -show_entries format=duration:stream=codec_name,width,height,r_frame_rate -of compact "in.mp4"`.
- Quote paths (Windows paths often have spaces). When done, give the user the full output path and its size and length.
- For long jobs, say roughly how long it will take. Use `-preset veryfast` when speed matters.

## Recipes
| Task | Command |
|---|---|
| Trim without re-encoding (fast, cuts on keyframes) | `ffmpeg -ss 00:01:05 -to 00:02:30 -i in.mp4 -c copy out.mp4` |
| Trim exactly (re-encode) | `ffmpeg -ss 65 -to 150 -i in.mp4 -c:v libx264 -crf 18 -preset veryfast -c:a aac -b:a 192k out.mp4` |
| Join clips (same format) | list file with `file 'a.mp4'` lines, then `ffmpeg -f concat -safe 0 -i list.txt -c copy out.mp4` |
| Vertical 9:16 (center crop) | `ffmpeg -i in.mp4 -vf "crop=ih*9/16:ih,scale=1080:1920" -c:a copy out.mp4` |
| Vertical with blurred background | `ffmpeg -i in.mp4 -filter_complex "[0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20[bg];[0]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" -c:a copy out.mp4` |
| Resize to 1080p | `-vf "scale=-2:1080"` |
| Speed 2x (video+audio) | `-filter_complex "[0:v]setpts=0.5*PTS[v];[0:a]atempo=2.0[a]" -map "[v]" -map "[a]"` |
| Text overlay | `-vf "drawtext=text='Hello':fontfile='C\:/Windows/Fonts/arialbd.ttf':fontsize=64:fontcolor=white:box=1:boxcolor=black@0.5:x=(w-tw)/2:y=h*0.1"` |
| Burn subtitles | `-vf "subtitles='subs.srt':force_style='FontSize=28,Outline=2'"` (escape `:` in Windows paths as `\:`) |
| Add music under voice | `ffmpeg -i in.mp4 -i music.mp3 -filter_complex "[1:a]volume=0.15[m];[0:a][m]amix=inputs=2:duration=first[a]" -map 0:v -map "[a]" -c:v copy out.mp4` |
| Extract audio | `ffmpeg -i in.mp4 -vn -c:a libmp3lame -q:a 2 out.mp3` |
| Fade in/out | `-vf "fade=t=in:st=0:d=0.5,fade=t=out:st=END-0.5:d=0.5"` (compute END from the duration) |
| Normalize loudness | `-af loudnorm=I=-14:TP=-1.5:LRA=11` |
| GIF | `ffmpeg -i in.mp4 -vf "fps=12,scale=600:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" out.gif` |
| Thumbnail at 3s | `ffmpeg -ss 3 -i in.mp4 -frames:v 1 thumb.jpg` |
| Screen recording to 1080p60 | `-vf "scale=-2:1080,fps=60" -c:v libx264 -crf 20` |

## Compress to a size (e.g. Discord 10 MB)
target video kbps = (size_MB x 8192 / duration_s) - audio_kbps (use 96 for audio). Two-pass:
`ffmpeg -y -i in.mp4 -c:v libx264 -b:v <K>k -pass 1 -an -f null NUL` then
`ffmpeg -i in.mp4 -c:v libx264 -b:v <K>k -pass 2 -c:a aac -b:a 96k out.mp4` (use `/dev/null` instead of `NUL` on Mac/Linux).

## Captions from speech
If the user wants auto-captions, check for `whisper` (pip `openai-whisper`) or `whisper.cpp`; install if the user agrees it is worth the download, transcribe to `.srt`, then burn in with the subtitles filter.
