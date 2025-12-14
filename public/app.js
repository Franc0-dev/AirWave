/**
 * AirWave - WebRTC Audio Client
 * Real-time audio streaming with minimal latency
 */

const elements = {
    audio: document.getElementById('audioPlayer'),
    playButton: document.getElementById('playButton'),
    waveform: document.getElementById('waveform'),
    connectionStatus: document.getElementById('connectionStatus'),
    latencyValue: document.querySelector('.latency-value'),
    volumeSlider: document.getElementById('volumeSlider'),
    volumeFill: document.getElementById('volumeFill'),
    volumeValue: document.getElementById('volumeValue'),
    listenersCount: document.getElementById('listenersCount'),
    bytesStreamed: document.getElementById('bytesStreamed'),
    startOverlay: document.getElementById('startOverlay'),
    startButton: document.getElementById('startButton'),
    deviceSelect: document.getElementById('deviceSelect'),
    refreshDevices: document.getElementById('refreshDevices')
};

const state = {
    isPlaying: false,
    ws: null,
    peerConnection: null,
    audioContext: null,
    analyser: null,
    mediaStream: null,
    useWebRTC: true,  // Try WebRTC first, fallback to HTTP
    devices: [],
    currentDevice: null
};

// ============================================================================
// WEBRTC AUDIO
// ============================================================================

async function startWebRTCAudio() {
    console.log('Starting WebRTC audio...');
    updateStatus('connecting');

    try {
        // Create audio context
        if (!state.audioContext) {
            state.audioContext = new (window.AudioContext || window.webkitAudioContext)({
                latencyHint: 'interactive',
                sampleRate: 48000
            });
        }

        if (state.audioContext.state === 'suspended') {
            await state.audioContext.resume();
        }

        // Create peer connection
        state.peerConnection = new RTCPeerConnection({
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' }
            ]
        });

        // Handle incoming tracks
        state.peerConnection.ontrack = (event) => {
            console.log('Received audio track:', event.track.kind);

            if (event.track.kind === 'audio') {
                const stream = new MediaStream([event.track]);
                state.mediaStream = stream;

                // Connect to audio element for playback
                elements.audio.srcObject = stream;
                elements.audio.play();

                // Create analyser for visualization
                if (!state.analyser) {
                    state.analyser = state.audioContext.createAnalyser();
                    state.analyser.fftSize = 256;
                }

                const source = state.audioContext.createMediaStreamSource(stream);
                source.connect(state.analyser);

                state.isPlaying = true;
                elements.playButton.classList.add('playing');
                updateStatus('connected');
                startWaveformAnimation();
            }
        };

        // Handle ICE candidates
        state.peerConnection.onicecandidate = (event) => {
            if (event.candidate && state.ws) {
                state.ws.send(JSON.stringify({
                    type: 'ice-candidate',
                    candidate: event.candidate
                }));
            }
        };

        // Handle connection state
        state.peerConnection.onconnectionstatechange = () => {
            console.log('Connection state:', state.peerConnection.connectionState);

            switch (state.peerConnection.connectionState) {
                case 'connected':
                    updateStatus('connected');
                    break;
                case 'disconnected':
                case 'failed':
                    updateStatus('disconnected');
                    stopPlayback();
                    break;
            }
        };

        // Add transceiver for receiving audio
        state.peerConnection.addTransceiver('audio', { direction: 'recvonly' });

        // Create offer
        const offer = await state.peerConnection.createOffer();
        await state.peerConnection.setLocalDescription(offer);

        // Send offer to server
        state.ws.send(JSON.stringify({
            type: 'offer',
            sdp: state.peerConnection.localDescription
        }));

        console.log('Sent WebRTC offer');

    } catch (err) {
        console.error('WebRTC error:', err);
        console.log('Falling back to HTTP streaming...');
        state.useWebRTC = false;
        startHTTPAudio();
    }
}

// ============================================================================
// HTTP FALLBACK
// ============================================================================

async function startHTTPAudio() {
    console.log('Starting HTTP audio (fallback)...');
    updateStatus('connecting');

    try {
        if (!state.audioContext) {
            state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }

        if (state.audioContext.state === 'suspended') {
            await state.audioContext.resume();
        }

        elements.audio.src = '/audio?t=' + Date.now();
        elements.audio.preload = 'none';
        await elements.audio.play();

        state.isPlaying = true;
        elements.playButton.classList.add('playing');
        updateStatus('connected');
        startWaveformAnimation();

    } catch (err) {
        console.error('HTTP audio error:', err);
        updateStatus('disconnected');
    }
}

// ============================================================================
// PLAYBACK CONTROL
// ============================================================================

async function startPlayback() {
    if (state.useWebRTC && state.ws && state.ws.readyState === WebSocket.OPEN) {
        await startWebRTCAudio();
    } else {
        await startHTTPAudio();
    }
}

function stopPlayback() {
    // Close WebRTC
    if (state.peerConnection) {
        state.peerConnection.close();
        state.peerConnection = null;
    }

    // Stop HTTP audio
    elements.audio.pause();
    elements.audio.src = '';
    elements.audio.srcObject = null;

    state.isPlaying = false;
    state.mediaStream = null;
    elements.playButton.classList.remove('playing');
}

function togglePlayback() {
    addTapFeedback(elements.playButton);

    if (state.isPlaying) {
        stopPlayback();
    } else {
        startPlayback();
    }
}

// ============================================================================
// WEBSOCKET
// ============================================================================

function connectWebSocket() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${location.host}/ws`;

    console.log('Connecting to WebSocket:', wsUrl);

    state.ws = new WebSocket(wsUrl);

    state.ws.onopen = () => {
        console.log('WebSocket connected');
        updateStatus('connected');
        startLatencyPing();
    };

    state.ws.onmessage = async (event) => {
        try {
            const data = JSON.parse(event.data);

            switch (data.type) {
                case 'answer':
                    if (state.peerConnection) {
                        await state.peerConnection.setRemoteDescription(data.sdp);
                        console.log('Set remote answer');
                    }
                    break;

                case 'ice-candidate':
                    if (state.peerConnection && data.candidate) {
                        await state.peerConnection.addIceCandidate(data.candidate);
                    }
                    break;

                case 'status':
                    if (data.data.device) {
                        state.currentDevice = data.data.device;
                        updateDeviceSelectUI();
                    }
                    break;

                case 'pong':
                    const latency = Date.now() - data.clientTime;
                    elements.latencyValue.textContent = latency;
                    break;
            }
        } catch (err) {
            console.error('WebSocket message error:', err);
        }
    };

    state.ws.onclose = () => {
        console.log('WebSocket disconnected');
        updateStatus('disconnected');
        stopLatencyPing();

        // Reconnect after 2 seconds
        setTimeout(connectWebSocket, 2000);
    };

    state.ws.onerror = (err) => console.error('WebSocket error:', err);
}

// ============================================================================
// WAVEFORM
// ============================================================================

let waveformAnimationId = null;

function setupWaveformCanvas() {
    const canvas = elements.waveform;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return { ctx, width: rect.width, height: rect.height };
}

function drawWaveform() {
    const { ctx, width, height } = setupWaveformCanvas();

    if (!state.analyser || !state.isPlaying) {
        drawIdleWaveform(ctx, width, height);
        return;
    }

    const bufferLength = state.analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    state.analyser.getByteFrequencyData(dataArray);

    ctx.clearRect(0, 0, width, height);

    const barCount = 32;
    const barWidth = (width / barCount) * 0.6;
    const barGap = (width / barCount) * 0.4;
    const centerY = height / 2;
    const maxBarHeight = height * 0.35;

    const gradient = ctx.createLinearGradient(0, centerY - maxBarHeight, 0, centerY + maxBarHeight);
    gradient.addColorStop(0, 'rgba(0, 122, 255, 0.8)');
    gradient.addColorStop(0.5, 'rgba(88, 86, 214, 0.9)');
    gradient.addColorStop(1, 'rgba(90, 200, 250, 0.8)');
    ctx.fillStyle = gradient;

    for (let i = 0; i < barCount; i++) {
        const dataIndex = Math.floor(i * bufferLength / barCount);
        const value = dataArray[dataIndex] / 255;
        const barHeight = Math.max(4, value * maxBarHeight);
        const x = i * (barWidth + barGap) + barGap / 2;
        ctx.beginPath();
        ctx.roundRect(x, centerY - barHeight, barWidth, barHeight * 2, 3);
        ctx.fill();
    }
}

function drawIdleWaveform(ctx, width, height) {
    ctx.clearRect(0, 0, width, height);
    const time = Date.now() / 1000;
    const centerY = height / 2;
    const barCount = 32;
    const barWidth = (width / barCount) * 0.6;
    const barGap = (width / barCount) * 0.4;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';

    for (let i = 0; i < barCount; i++) {
        const wave = Math.sin(time * 2 + i * 0.3) * 0.5 + 0.5;
        const barHeight = 4 + wave * 8;
        const x = i * (barWidth + barGap) + barGap / 2;
        ctx.beginPath();
        ctx.roundRect(x, centerY - barHeight, barWidth, barHeight * 2, 2);
        ctx.fill();
    }
}

function startWaveformAnimation() {
    function animate() {
        drawWaveform();
        waveformAnimationId = requestAnimationFrame(animate);
    }
    if (!waveformAnimationId) animate();
}

// ============================================================================
// UTILITIES
// ============================================================================

let latencyInterval = null;

function startLatencyPing() {
    sendLatencyPing();
    latencyInterval = setInterval(sendLatencyPing, 2000);
}

function stopLatencyPing() {
    if (latencyInterval) clearInterval(latencyInterval);
    elements.latencyValue.textContent = '--';
}

function sendLatencyPing() {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
    }
}

function updateStatus(status) {
    const statusPill = elements.connectionStatus;
    const statusText = statusPill.querySelector('.status-text');
    statusPill.classList.remove('status-disconnected', 'status-connecting', 'status-connected', 'status-buffering');

    switch (status) {
        case 'connected':
            statusPill.classList.add('status-connected');
            statusText.textContent = 'Connected';
            break;
        case 'connecting':
            statusPill.classList.add('status-connecting');
            statusText.textContent = 'Connecting...';
            break;
        default:
            statusPill.classList.add('status-disconnected');
            statusText.textContent = 'Disconnected';
    }
}

function addTapFeedback(element) {
    element.classList.add('tap-feedback');
    setTimeout(() => element.classList.remove('tap-feedback'), 300);
}

function updateVolumeUI(value) {
    elements.volumeFill.style.width = `${value}%`;
    elements.volumeValue.textContent = `${value}%`;
    elements.audio.volume = value / 100;
}

async function fetchDevices() {
    elements.refreshDevices.classList.add('loading');
    try {
        const response = await fetch('/api/devices');
        const data = await response.json();
        state.devices = data.devices || [];
        state.currentDevice = data.current;
        updateDeviceSelectUI();
    } catch (err) {
        console.error('Failed to fetch devices:', err);
    }
    elements.refreshDevices.classList.remove('loading');
}

function updateDeviceSelectUI() {
    const select = elements.deviceSelect;
    if (state.devices.length === 0) {
        select.innerHTML = '<option value="">No devices</option>';
        return;
    }
    select.innerHTML = state.devices.map(device => {
        const selected = device === state.currentDevice ? 'selected' : '';
        return `<option value="${device}" ${selected}>${device}</option>`;
    }).join('');
}

async function changeDevice(deviceName) {
    if (!deviceName) return;
    try {
        await fetch('/api/device', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device: deviceName })
        });
        state.currentDevice = deviceName;
        if (state.isPlaying) {
            stopPlayback();
            setTimeout(startPlayback, 500);
        }
    } catch (err) {
        console.error('Error changing device:', err);
    }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

function handleStart() {
    elements.startOverlay.classList.add('hidden');
    connectWebSocket();
    fetchDevices();
    startWaveformAnimation();
}

function setupEventListeners() {
    elements.startButton.addEventListener('click', handleStart);
    elements.startOverlay.addEventListener('click', (e) => {
        if (e.target === elements.startOverlay) handleStart();
    });
    elements.playButton.addEventListener('click', togglePlayback);
    elements.volumeSlider.addEventListener('input', (e) => updateVolumeUI(e.target.value));
    elements.deviceSelect.addEventListener('change', (e) => changeDevice(e.target.value));
    elements.refreshDevices.addEventListener('click', () => {
        addTapFeedback(elements.refreshDevices);
        fetchDevices();
    });

    elements.audio.addEventListener('playing', () => {
        state.isPlaying = true;
        elements.playButton.classList.add('playing');
        updateStatus('connected');
    });

    elements.audio.addEventListener('pause', () => {
        state.isPlaying = false;
        elements.playButton.classList.remove('playing');
    });

    document.addEventListener('touchend', (e) => {
        const now = Date.now();
        if (now - (window.lastTouchEnd || 0) < 300) e.preventDefault();
        window.lastTouchEnd = now;
    }, { passive: false });
}

function init() {
    console.log('AirWave WebRTC initializing...');
    updateVolumeUI(80);
    elements.audio.volume = 0.8;
    setupEventListeners();
    drawIdleWaveform(...Object.values(setupWaveformCanvas()).slice(1));
    console.log('AirWave ready');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
