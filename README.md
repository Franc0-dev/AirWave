# 🎵 AirWave

Stream Windows PC audio to iPhone Safari over Wi-Fi. No Bluetooth, no Mac, no native app required.

## Features

- 🎧 Real-time PC audio streaming
- 📱 Works entirely in Safari (no app needed)
- 🌙 Premium iOS-style dark mode UI
- 📊 Live waveform visualization
- 🔒 LAN-only secure streaming
- ⚡ Low-latency HTTP streaming

## Requirements

### Windows PC
- **Windows 10/11**
- **Node.js 18+** — [Download](https://nodejs.org/)
- **FFmpeg** — [Download](https://ffmpeg.org/download.html)
- **Audio capture** — Stereo Mix OR [VB-Audio Virtual Cable](https://vb-audio.com/Cable/)

### iPhone
- **iPhone running iOS 14+**
- **Safari browser**
- **Same Wi-Fi network as PC**

---

## Quick Start

### 1. Install FFmpeg

Download FFmpeg from [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) (essentials build).

Extract and add to PATH:
```powershell
# Extract to C:\ffmpeg and add to PATH
$env:Path += ";C:\ffmpeg\bin"
# Or add permanently via System Environment Variables
```

Verify installation:
```powershell
ffmpeg -version
```

### 2. Enable Audio Capture

**Option A: Stereo Mix (Built-in)**
1. Right-click speaker icon → **Sounds**
2. **Recording** tab → Right-click empty area
3. Check **Show Disabled Devices**
4. Right-click **Stereo Mix** → **Enable**

**Option B: VB-Audio Virtual Cable (Recommended)**
1. Download from [vb-audio.com/Cable](https://vb-audio.com/Cable/)
2. Install and restart
3. Set **CABLE Input** as default playback device
4. AirWave will capture from **CABLE Output**

### 3. Start the Server

```powershell
cd c:\Users\Franc\OneDrive\Desktop\AirWave
npm install
npm start
```

You'll see:
```
============================================================
  🎵  AirWave Server
============================================================

  Local:   http://localhost:3000
  Network: http://192.168.x.x:3000

  Open the Network URL on your iPhone Safari
============================================================
```

### 4. Connect from iPhone

1. Open **Safari** on iPhone
2. Go to the **Network URL** shown in terminal
3. Tap **Connect**
4. Tap the **Play** button

---

## Performance Tuning

### Lower Latency
Latency depends on:
- **Router quality** — Better routers = lower latency
- **Wi-Fi signal** — 5GHz preferred over 2.4GHz
- **Network congestion** — Less devices = better performance

Typical latency: **200-500ms** on good Wi-Fi.

### FFmpeg Buffer Tuning
Edit `server.js` to adjust:
```javascript
'-audio_buffer_size', '50',  // Lower = less latency, more glitches
```

### Audio Quality
Default: 128kbps AAC. Adjust in `server.js`:
```javascript
'-b:a', '256k',  // Higher bitrate = better quality
```

---

## Troubleshooting

### "No audio devices found"
- Enable Stereo Mix (see setup above)
- Install VB-Audio Virtual Cable
- Restart after audio driver changes

### Audio not playing on iPhone
- Make sure iPhone is not on silent mode
- Tap "Connect" first, then "Play"
- Check Safari is not muted in Control Center

### Audio stops when screen locks
This is an iOS limitation. Audio should continue for 30-60s but may stop after that. Keep the screen on for continuous playback.

### High latency
- Use 5GHz Wi-Fi
- Reduce buffer size in FFmpeg settings
- Ensure PC and iPhone are on same network

---

## Security Notes

⚠️ **LAN-only Access**
- Server only accessible on local network
- No authentication required
- Anyone on your Wi-Fi can connect
- **Do not use on public Wi-Fi**

For added security, consider:
- Using a guest network
- Setting up firewall rules
- Adding HTTP basic auth (modify `server.js`)

---

## Architecture

```
┌─────────────────────┐     ┌─────────────────────┐
│     Windows PC      │     │    iPhone Safari    │
├─────────────────────┤     ├─────────────────────┤
│  System Audio       │     │                     │
│       ↓             │     │   <audio> element   │
│  FFmpeg (dshow)     │     │       ↓             │
│       ↓             │     │  Native AAC Decoder │
│  AAC Encoder        │     │       ↓             │
│       ↓             │────▶│  Audio Output       │
│  HTTP Stream        │     │       ↓             │
│  /audio endpoint    │     │  AirPods/Earbuds    │
│                     │     │                     │
│  WebSocket          │◀───▶│  Status/Latency     │
│  /ws endpoint       │     │                     │
└─────────────────────┘     └─────────────────────┘
```

---

## License

MIT
