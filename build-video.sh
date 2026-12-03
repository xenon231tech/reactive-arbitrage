#!/bin/bash
set -e
D=/home/hatch/workspace/reactive-arbitrage/docs
W=/home/hatch/workspace/reactive-arbitrage/.video-work
rm -rf $W && mkdir -p $W
cd $D
scenes=(
"card-title.png|6|static"
"shot-02-frontend-live.png|8|zoom"
"crop-spread.png|9|zoom"
"card-test1.png|11|static"
"card-test2.png|9|static"
"crop-profit.png|7|zoom"
"crop-rounds.png|7|zoom"
"card-how.png|6|static"
"card-honest.png|5|static"
"card-total.png|3|static"
"card-end.png|4|static"
)
i=0
for s in "${scenes[@]}"; do
  IFS='|' read -r file dur mode <<< "$s"
  frames=$((dur*30))
  if [ "$mode" = "zoom" ]; then
    ffmpeg -y -v error -loop 1 -i "$file" -vf "scale=3840:2160,zoompan=z='min(zoom+0.00045,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=$frames:s=1920x1080:fps=30,fade=t=in:st=0:d=0.4,fade=t=out:st=$((dur-1)):d=0.6,format=yuv420p" -frames:v $frames -c:v libx264 -preset medium -crf 20 $W/scene-$i.mp4
  else
    ffmpeg -y -v error -loop 1 -i "$file" -vf "scale=1920:1080,fade=t=in:st=0:d=0.4,fade=t=out:st=$((dur-1)):d=0.6,format=yuv420p" -t $dur -c:v libx264 -preset medium -crf 20 $W/scene-$i.mp4
  fi
  echo "scene $i done ($file ${dur}s)"
  i=$((i+1))
done
for j in $(seq 0 10); do echo "file '$W/scene-$j.mp4'"; done > $W/list.txt
ffmpeg -y -v error -f concat -safe 0 -i $W/list.txt -c copy $W/video-only.mp4
ffmpeg -y -v error -i $W/video-only.mp4 -i narration.mp3 -filter_complex "[1:a]adelay=500:all=1,apad[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 128k -shortest $D/demo-video.mp4
ffprobe -hide_banner $D/demo-video.mp4 2>&1 | grep -E "Duration|Stream"
ls -la $D/demo-video.mp4
