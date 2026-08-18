(() => {
  // ---------- DOM ----------
  const recordBtn   = document.getElementById('recordBtn');
  const fileInput   = document.getElementById('fileInput');
  const clearBtn    = document.getElementById('clearBtn');
  const terminal    = document.getElementById('terminal');
  const byteMeta    = document.getElementById('byteMeta');
  const powerNum    = document.getElementById('powerNum');
  const flavorText  = document.getElementById('flavorText');
  const statusPill  = document.getElementById('statusPill');
  const statusText  = document.getElementById('statusText');
  const dballRow    = document.getElementById('dballRow');
  const copyBtn     = document.getElementById('copyBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const playback    = document.getElementById('playback');
  const canvas      = document.getElementById('viz');
  const ctx2d       = canvas.getContext('2d');

  // ---------- state ----------
  let audioCtx, analyser, sourceNode, dataArray, rafId;
  let mediaStream, mediaRecorder, recordedBlobChunks = [];
  let isRecording = false;
  let liveByteTimer = null;
  let allBinaryBytes = []; // array of "01001000" style strings
  let dballIndex = 0;
  let dballInterval = null;

  const FLAVORS = [
    "reading ki signature...",
    "calculating combat power...",
    "sensing energy pattern...",
    "cross-referencing power level database...",
    "signal locked."
  ];
  let flavorIdx = 0;

  // ---------- dragon balls ----------
  for (let i = 1; i <= 7; i++) {
    const b = document.createElement('div');
    b.className = 'dball';
    b.innerHTML = '<span class="star">' + '★'.repeat(i) + '</span>';
    dballRow.appendChild(b);
  }
  const dballs = [...dballRow.querySelectorAll('.dball')];

  function startDballCycle(){
    stopDballCycle();
    dballIndex = 0;
    dballInterval = setInterval(() => {
      dballs.forEach(b => b.classList.remove('lit'));
      for (let i = 0; i <= dballIndex % 7; i++) dballs[i].classList.add('lit');
      dballIndex++;
    }, 550);
  }
  function stopDballCycle(){
    if (dballInterval) clearInterval(dballInterval);
    dballInterval = null;
  }
  function resetDballs(){
    stopDballCycle();
    dballs.forEach(b => b.classList.remove('lit'));
  }

  // ---------- status ----------
  function setStatus(text, mode){
    statusText.textContent = text;
    statusPill.style.color = mode === 'active' ? 'var(--scouter-red)' : (mode === 'busy' ? 'var(--dball-gold)' : 'var(--ki-cyan)');
    statusPill.style.borderColor = mode === 'active' ? 'var(--scouter-red)' : (mode === 'busy' ? '#8a6a0f' : 'var(--ki-cyan-dim)');
  }

  // ---------- canvas sizing ----------
  function fitCanvas(){
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx2d.setTransform(dpr,0,0,dpr,0,0);
  }
  window.addEventListener('resize', fitCanvas);
  fitCanvas();

  function drawIdle(){
    const w = canvas.clientWidth, h = canvas.clientHeight;
    ctx2d.clearRect(0,0,w,h);
    ctx2d.strokeStyle = '#0f5866';
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.moveTo(0, h/2);
    ctx2d.lineTo(w, h/2);
    ctx2d.stroke();
  }
  drawIdle();

  function drawWave(arr){
    const w = canvas.clientWidth, h = canvas.clientHeight;
    ctx2d.clearRect(0,0,w,h);
    ctx2d.lineWidth = 2;
    ctx2d.strokeStyle = '#2be8ff';
    ctx2d.shadowColor = '#2be8ff';
    ctx2d.shadowBlur = 8;
    ctx2d.beginPath();
    const step = w / arr.length;
    for (let i = 0; i < arr.length; i++){
      const v = arr[i] / 255;
      const y = v * h;
      const x = i * step;
      if (i === 0) ctx2d.moveTo(x, y); else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();
    ctx2d.shadowBlur = 0;
  }

  // ---------- binary helpers ----------
  function byteToBin(byteVal){
    return byteVal.toString(2).padStart(8, '0');
  }

  function appendByteToTerminal(binStr, highlight){
    // remove placeholder if present
    const ph = terminal.querySelector('.placeholder');
    if (ph) ph.remove();
    const old = terminal.querySelector('.cursor-blink');
    if (old) old.remove();

    const span = document.createElement('span');
    span.className = 'byte-chunk' + (highlight ? ' hi' : '');
    span.textContent = binStr + ' ';
    terminal.appendChild(span);

    const cursor = document.createElement('span');
    cursor.className = 'cursor-blink';
    terminal.appendChild(cursor);

    terminal.scrollTop = terminal.scrollHeight;
    allBinaryBytes.push(binStr);
    byteMeta.textContent = allBinaryBytes.length + ' bytes';
  }

  function updatePowerLevel(rms){
    const level = Math.floor(rms * 999999);
    powerNum.textContent = level.toLocaleString('en-US').padStart(6,'0');
    if (level > 9000){
      powerNum.classList.add('over9000');
      flavorText.textContent = "IT'S OVER 9000!!";
    } else {
      powerNum.classList.remove('over9000');
      flavorText.textContent = FLAVORS[flavorIdx % FLAVORS.length];
      if (Math.random() < 0.02) flavorIdx++;
    }
  }

  function getRMS(byteArr){
    let sum = 0;
    for (let i = 0; i < byteArr.length; i++){
      const norm = (byteArr[i] - 128) / 128;
      sum += norm * norm;
    }
    return Math.sqrt(sum / byteArr.length);
  }

  // ---------- live recording ----------
  async function initAudioCtx(){
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
  }

  async function startRecording(){
    try {
      await initAudioCtx();
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err){
      setStatus('MIC BLOCKED', 'busy');
      flavorText.textContent = 'Cannot access microphone — check browser permissions.';
      return;
    }

    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    sourceNode.connect(analyser);
    dataArray = new Uint8Array(analyser.fftSize);

    recordedBlobChunks = [];
    mediaRecorder = new MediaRecorder(mediaStream);
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedBlobChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recordedBlobChunks, { type: 'audio/webm' });
      playback.src = URL.createObjectURL(blob);
      playback.style.display = 'block';
    };
    mediaRecorder.start();

    isRecording = true;
    recordBtn.classList.add('recording');
    recordBtn.innerHTML = '<span class="dot"></span> Ihunong ang record';
    setStatus('RECORDING', 'active');
    startDballCycle();
    clearTerminal(true);

    let sampleCounter = 0;
    const loop = () => {
      analyser.getByteTimeDomainData(dataArray);
      drawWave(dataArray);
      const rms = getRMS(dataArray);
      updatePowerLevel(rms);

      sampleCounter++;
      // append a binary byte roughly every ~140ms of animation frames
      if (sampleCounter % 9 === 0){
        const midSample = dataArray[Math.floor(dataArray.length/2)];
        appendByteToTerminal(byteToBin(midSample), rms > 0.35);
      }
      rafId = requestAnimationFrame(loop);
    };
    loop();
  }

  function stopRecording(){
    isRecording = false;
    recordBtn.classList.remove('recording');
    recordBtn.innerHTML = '<span class="dot"></span> Mag-record';
    setStatus('STANDBY', 'idle');
    resetDballs();
    if (rafId) cancelAnimationFrame(rafId);
    drawIdle();
    powerNum.classList.remove('over9000');
    flavorText.textContent = 'Scan complete.';

    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
    if (sourceNode) sourceNode.disconnect();
  }

  recordBtn.addEventListener('click', () => {
    if (!isRecording) startRecording(); else stopRecording();
  });

  // ---------- import & decode file ----------
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (isRecording) stopRecording();

    setStatus('DECODING', 'busy');
    clearTerminal(true);
    playback.src = URL.createObjectURL(file);
    playback.style.display = 'block';

    try {
      await initAudioCtx();
      const arrayBuffer = await file.arrayBuffer();
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      processImportedBuffer(audioBuffer);
    } catch (err){
      setStatus('ERROR', 'busy');
      flavorText.textContent = 'Dili ma-decode ang file. Sulayi ug lain nga audio format.';
    }
  });

  function processImportedBuffer(audioBuffer){
    setStatus('SCANNING', 'active');
    startDballCycle();

    const channel = audioBuffer.getChannelData(0);
    const TARGET_SAMPLES = 240; // keep binary log readable
    const step = Math.max(1, Math.floor(channel.length / TARGET_SAMPLES));
    const samples = [];
    for (let i = 0; i < channel.length; i += step){
      samples.push(channel[i]);
    }

    // draw a static waveform preview immediately
    const preview = samples.map(v => Math.floor((v + 1) * 127.5));
    drawWave(Uint8Array.from(preview));

    let idx = 0;
    const feed = setInterval(() => {
      if (idx >= samples.length){
        clearInterval(feed);
        setStatus('STANDBY', 'idle');
        resetDballs();
        flavorText.textContent = 'Import complete — full reading logged.';
        return;
      }
      const norm = samples[idx];
      const byteVal = Math.min(255, Math.max(0, Math.floor((norm + 1) * 127.5)));
      const rms = Math.abs(norm);
      updatePowerLevel(rms);
      appendByteToTerminal(byteToBin(byteVal), rms > 0.5);
      idx++;
    }, 35);
  }

  // ---------- terminal utilities ----------
  function clearTerminal(silent){
    terminal.innerHTML = '<span class="placeholder">// scanning...</span>';
    allBinaryBytes = [];
    byteMeta.textContent = '0 bytes';
    if (!silent){
      terminal.innerHTML = '<span class="placeholder">// Awaiting audio input... mag-record ka o mag-import ug sound file aron mo-gawas diri ang binary reading sa scouter.</span>';
    }
  }

  clearBtn.addEventListener('click', () => {
    if (isRecording) stopRecording();
    clearTerminal(false);
    resetDballs();
    drawIdle();
    powerNum.textContent = '000,000';
    powerNum.classList.remove('over9000');
    flavorText.textContent = '';
    setStatus('STANDBY', 'idle');
    playback.style.display = 'none';
    playback.removeAttribute('src');
  });

  copyBtn.addEventListener('click', async () => {
    const text = allBinaryBytes.join(' ');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => copyBtn.textContent = 'Copy binary', 1200);
    } catch (e){
      copyBtn.textContent = 'Copy failed';
      setTimeout(() => copyBtn.textContent = 'Copy binary', 1200);
    }
  });

  downloadBtn.addEventListener('click', () => {
    const text = allBinaryBytes.join(' ');
    if (!text) return;
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scouter_binary_log.txt';
    a.click();
    URL.revokeObjectURL(url);
  });

})();
