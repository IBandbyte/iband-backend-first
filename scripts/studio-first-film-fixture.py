import subprocess
import sys
from pathlib import Path

directory = Path(sys.argv[1])
font = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'

def ffmpeg(*args):
    subprocess.run(['/usr/bin/ffmpeg', '-nostdin', '-v', 'error', *args], check=True)

def visible_clip(name, size, background, label, speech, delay, flash_start, flash_end):
    marks = [
        'drawbox=x=iw/10:y=0:w=iw*8/10:h=ih/7:color=0xdeb341:t=fill',
        'drawbox=x=iw/10:y=ih*6/7:w=iw*8/10:h=ih/7:color=0xd94ab6:t=fill',
        'drawbox=x=0:y=ih/7:w=iw/9:h=ih*5/7:color=0xe24646:t=fill',
        'drawbox=x=iw*8/9:y=ih/7:w=iw/9:h=ih*5/7:color=0x37c8e0:t=fill',
        f'drawbox=x=iw/3:y=ih*58/100:w=iw/3:h=ih/12:color=white:t=fill:enable=between(t\\,{flash_start}\\,{flash_end})',
        f'drawtext=fontfile={font}:text=TOP:fontcolor=black:fontsize=25:x=(w-tw)/2:y=h/24',
        f'drawtext=fontfile={font}:text={label}:fontcolor=white:fontsize=23:x=(w-tw)/2:y=h/3',
        f'drawtext=fontfile={font}:text=SYNTHETIC FIXTURE:fontcolor=white:fontsize=16:x=(w-tw)/2:y=h*45/100',
    ]
    ffmpeg('-f', 'lavfi', '-i', f'color=c={background}:s={size}:r=25:d=2',
           '-f', 'lavfi', '-i', f"flite=text='{speech}':voice=slt", '-vf', ','.join(marks),
           '-af', f'aresample=48000,adelay={delay}:all=1,apad,atrim=duration=2',
           '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac',
           '-b:a', '128k', '-t', '2', '-movflags', '+faststart', str(directory/name))

visible_clip('01 Landscape wide.mp4', '640x360', '0x253750', 'LANDSCAPE WIDE',
             'Hold the wide shot.', 280, 1.78, 1.99)
visible_clip('portrait-reference.mp4', '360x640', '0x52314d', 'PORTRAIT REACTION',
             'I saw the key.', 360, 0, 0.14)
source = directory/'portrait-reference.mp4'
stored = directory/'stored-sideways.mov'
ffmpeg('-i', str(source), '-vf', 'transpose=clock', '-c:v', 'libx264', '-threads', '1',
       '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-f', 'mov', str(stored))
ffmpeg('-display_rotation:v:0', '90', '-i', str(stored), '-map', '0', '-c', 'copy', '-movflags',
       '+faststart', '-f', 'mov', str(directory/'02 Rotated reaction.mov'))

ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=4',
       '-af', 'volume=0.3', '-c:a', 'pcm_s16le', str(directory/'03 Synthetic soundtrack.wav'))
