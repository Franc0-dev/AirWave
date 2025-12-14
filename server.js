/**
 * AirWave Server - WebRTC Edition
 * Real-time PC audio streaming with minimal latency
 */

const express = require('express');
const { spawn, execSync } = require('child_process');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const http = require('http');
const dgram = require('dgram');

// WebRTC imports
const { RTCPeerConnection, RTCSessionDescription, MediaStreamTrack } = require('werift');

const CONFIG = {
    port: 3000,
    audio: {
        sampleRate: 48000,
        channels: 2,
        bitrate: '96k'
    }
};

// ============================================================================
// UTILITIES
// ============================================================================

function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return '127.0.0.1';
}

function listAudioDevices() {
    try {
        const result = execSync('ffmpeg -list_devices true -f dshow -i dummy 2>&1', {
            encoding: 'utf8',
            timeout: 5000
        });

        const devices = [];
        for (const line of result.split('\n')) {
            if (line.includes('(audio)')) {
                const match = line.match(/"([^"]+)"/);
                if (match) devices.push(match[1]);
            }
        }
        return devices;
    } catch (err) {
        const output = err.stdout || err.stderr || '';
        const devices = [];
        for (const line of output.split('\n')) {
            if (line.includes('(audio)')) {
                const match = line.match(/"([^"]+)"/);
                if (match) devices.push(match[1]);
            }
        }
        return devices;
    }
}

function findSystemAudioDevice() {
    const devices = listAudioDevices();
    console.log('Available audio devices:', devices);

    const priorities = ['Mezcla estéreo', 'Stereo Mix', 'CABLE Output', 'What U Hear', 'Voicemod'];

    for (const priority of priorities) {
        const device = devices.find(d => d.toLowerCase().includes(priority.toLowerCase()));
        if (device) {
            console.log(`Found system audio device: "${device}"`);
            return device;
        }
    }

    if (devices.length > 0) {
        console.warn(`No system audio device found. Using: "${devices[0]}"`);
        return devices[0];
    }

    throw new Error('No audio devices found');
}

// ============================================================================
// SERVER SETUP
// ============================================================================

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const state = {
    ffmpeg: null,
    isStreaming: false,
    audioDevice: null,
    peerConnections: new Map(), // clientId -> RTCPeerConnection
    audioTracks: new Map(),     // clientId -> MediaStreamTrack
    wsClients: new Set(),
    udpSocket: null,
    rtpPort: 5000 + Math.floor(Math.random() * 1000)
};

// ============================================================================
// RTP AUDIO BROADCAST
// ============================================================================

function startRtpBroadcast() {
    if (state.udpSocket) return;

    console.log(`Starting RTP broadcast listener on port ${state.rtpPort}`);
    state.udpSocket = dgram.createSocket('udp4');

    state.udpSocket.on('message', (msg) => {
        // Broadcast RTP packet to all connected audio tracks
        for (const track of state.audioTracks.values()) {
            try {
                track.writeRtp(msg);
            } catch (err) {
                // Ignore write errors
            }
        }
    });

    state.udpSocket.bind(state.rtpPort);

    startFFmpegRtp();
}

function stopRtpBroadcast() {
    if (state.audioTracks.size > 0) return; // Don't stop if clients still connected

    console.log('Stopping RTP broadcast');

    if (state.ffmpeg) {
        state.ffmpeg.kill('SIGTERM');
        state.ffmpeg = null;
    }

    if (state.udpSocket) {
        state.udpSocket.close();
        state.udpSocket = null;
    }

    state.isStreaming = false;
}

function startFFmpegRtp() {
    if (state.ffmpeg) return;

    if (!state.audioDevice) {
        try {
            state.audioDevice = findSystemAudioDevice();
        } catch (err) {
            console.error(err.message);
            return;
        }
    }

    console.log(`Starting FFmpeg RTP stream from "${state.audioDevice}"`);

    const args = [
        // Low latency flags
        '-fflags', 'nobuffer+flush_packets',
        '-flags', 'low_delay',
        '-thread_queue_size', '1024', // Prevent input buffer drops

        // Input
        '-f', 'dshow',
        '-audio_buffer_size', '200',  // Increased to 200ms to stop cuts
        '-i', `audio=${state.audioDevice}`,

        // Encode Opus (Standard for WebRTC)
        '-c:a', 'libopus',
        '-b:a', '128k',
        '-ac', '2',
        '-ar', '48000',
        '-application', 'lowdelay',

        // Output RTP
        '-f', 'rtp',
        `rtp://127.0.0.1:${state.rtpPort}`
    ];

    state.ffmpeg = spawn('ffmpeg', args);
    state.isStreaming = true;

    state.ffmpeg.stderr.on('data', (data) => {
        const msg = data.toString();
        // Log all FFmpeg output for debugging
        console.log('FFmpeg:', msg.trim());
    });

    state.ffmpeg.on('close', (code) => {
        console.log(`FFmpeg exited with code ${code}`);
        state.ffmpeg = null;
    });
}

// ============================================================================
// WEBRTC SIGNALING
// ============================================================================

wss.on('connection', (ws, req) => {
    const clientId = Math.random().toString(36).substring(7);
    console.log(`WebSocket client connected: ${clientId}`);

    state.wsClients.add(ws);

    ws.on('message', async (message) => {
        try {
            const data = JSON.parse(message);

            switch (data.type) {
                case 'offer':
                    await handleOffer(ws, clientId, data);
                    break;

                case 'ice-candidate':
                    await handleIceCandidate(clientId, data);
                    break;

                case 'ping':
                    ws.send(JSON.stringify({
                        type: 'pong',
                        clientTime: data.clientTime,
                        serverTime: Date.now()
                    }));
                    break;
            }
        } catch (err) {
            console.error('WebSocket message error:', err);
        }
    });

    ws.on('close', () => {
        console.log(`WebSocket client disconnected: ${clientId}`);
        state.wsClients.delete(ws);

        if (state.peerConnections.has(clientId)) {
            state.peerConnections.get(clientId).close();
            state.peerConnections.delete(clientId);
        }

        if (state.audioTracks.has(clientId)) {
            state.audioTracks.delete(clientId);
        }

        if (state.audioTracks.size === 0) {
            stopRtpBroadcast();
        }
    });

    // Send initial status
    ws.send(JSON.stringify({
        type: 'status',
        data: {
            streaming: state.isStreaming,
            device: state.audioDevice,
            clients: state.peerConnections.size
        }
    }));
});

/**
 * Handle WebRTC offer from client
 */
async function handleOffer(ws, clientId, data) {
    console.log(`Received offer from ${clientId}`);

    try {
        // Create peer connection
        const pc = new RTCPeerConnection({
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' }
            ]
        });

        state.peerConnections.set(clientId, pc);

        // Create Audio Track
        const audioTrack = new MediaStreamTrack({ kind: 'audio' });
        pc.addTrack(audioTrack);
        state.audioTracks.set(clientId, audioTrack);

        // Start RTP broadcast if not running
        startRtpBroadcast();

        // Handle ICE candidates
        pc.onicecandidate = (event) => {
            if (event.candidate) {
                ws.send(JSON.stringify({
                    type: 'ice-candidate',
                    candidate: event.candidate
                }));
            }
        };

        // Set remote description (client's offer)
        // Try to use the object directly first
        try {
            await pc.setRemoteDescription(data.sdp);
        } catch (err) {
            console.error('setRemoteDescription failed with object, trying constructor...');
            // If that fails, try constructing it
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp.type, data.sdp.sdp));
        }

        // Create and set local description (our answer)
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        // Send answer to client
        ws.send(JSON.stringify({
            type: 'answer',
            sdp: pc.localDescription
        }));

        console.log(`Sent answer to ${clientId}`);

    } catch (err) {
        console.error('Error handling offer:', err);
        // Log the SDP for debugging
        if (data.sdp) {
            console.log('Failed SDP:', JSON.stringify(data.sdp).substring(0, 200) + '...');
        }
    }
}

async function handleIceCandidate(clientId, data) {
    const pc = state.peerConnections.get(clientId);
    if (pc && data.candidate) {
        try {
            await pc.addIceCandidate(data.candidate);
        } catch (err) {
            console.error('Error adding ICE candidate:', err);
        }
    }
}

// ============================================================================
// HTTP ROUTES (Fallback + API)
// ============================================================================

// Fallback HTTP audio stream for non-WebRTC browsers
app.get('/audio', (req, res) => {
    console.log('HTTP audio fallback requested');

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Transfer-Encoding', 'chunked');
    res.flushHeaders();

    // Start FFmpeg for this client
    startFFmpegForClient(res);

    req.on('close', () => {
        console.log('HTTP audio client disconnected');
    });
});

function startFFmpegForClient(res) {
    if (!state.audioDevice) {
        try {
            state.audioDevice = findSystemAudioDevice();
        } catch (err) {
            console.error(err.message);
            return;
        }
    }

    const ffmpeg = spawn('ffmpeg', [
        '-fflags', 'nobuffer+flush_packets',
        '-flags', 'low_delay',
        '-f', 'dshow',
        '-audio_buffer_size', '20',
        '-i', `audio=${state.audioDevice}`,
        '-acodec', 'libmp3lame',
        '-b:a', '64k',
        '-ac', '2',
        '-ar', '44100',
        '-f', 'mp3',
        '-flush_packets', '1',
        '-reservoir', '0',
        'pipe:1'
    ]);

    ffmpeg.stdout.pipe(res);

    ffmpeg.stderr.on('data', (data) => {
        const msg = data.toString();
        if (msg.includes('error') || msg.includes('Error')) {
            console.error('FFmpeg:', msg);
        }
    });

    ffmpeg.on('close', () => {
        console.log('FFmpeg process closed');
    });
}

app.get('/api/devices', (req, res) => {
    res.json({
        devices: listAudioDevices(),
        current: state.audioDevice
    });
});

app.post('/api/device', (req, res) => {
    const { device } = req.body;
    if (!device) return res.status(400).json({ error: 'Device required' });
    state.audioDevice = device;
    res.json({ success: true, device });
});

// ============================================================================
// START SERVER
// ============================================================================

const localIP = getLocalIP();

server.listen(CONFIG.port, () => {
    console.log('\n' + '='.repeat(60));
    console.log('  🎵  AirWave Server (WebRTC Edition)');
    console.log('='.repeat(60));
    console.log(`\n  Local:   http://localhost:${CONFIG.port}`);
    console.log(`  Network: http://${localIP}:${CONFIG.port}`);
    console.log('\n  Open the Network URL on your iPhone Safari');
    console.log('='.repeat(60) + '\n');

    console.log('Detecting audio devices...');
    try {
        state.audioDevice = findSystemAudioDevice();
    } catch (err) {
        console.error('⚠️  ' + err.message);
    }
});

process.on('SIGINT', () => {
    console.log('\nShutting down...');
    for (const pc of state.peerConnections.values()) {
        pc.close();
    }
    server.close();
    process.exit(0);
});
