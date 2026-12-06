// =========================================================
// 1. ANSWER KEY & MARKING CONFIGURATION
// =========================================================
const ANSWER_KEY = {
  1: 'B', 2: 'C', 3: 'B', 4: 'B', 5: 'B',
  6: 'C', 7: 'B', 8: 'B', 9: 'B', 10: 'B',
  11: 'C', 12: 'B', 13: 'C', 14: 'B', 15: 'D',
  16: 'B', 17: 'C', 18: 'C', 19: 'C', 20: 'B'
};

const OPTIONS = ['A', 'B', 'C', 'D'];
const STORAGE_KEY = 'gitanushilanam_2026_records_v1';
const GEMINI_KEY_STORAGE = 'gitanushilanam_2026_gemini_key';

// Canonical warped canvas geometry
const MARKER_LEFT = 200;
const MARKER_TOP = 320;
const MARKER_W = 800;
const MARKER_H = 950;
const WARP_W = 1280;
const WARP_H = 1350;

// =========================================================
// 2. APPLICATION STATE
// =========================================================
let cvReady = false;
let currentStream = null;
let useFrontCamera = false;
let torchEnabled = false;
let preferredBackDeviceId = null;
let currentScanResponses = {};
let records = loadRecords();

const video = document.getElementById('video');
const captureCanvas = document.getElementById('captureCanvas');
const annotatedCanvas = document.getElementById('annotatedCanvas');
const captureBtn = document.getElementById('captureBtn');
const startCamBtn = document.getElementById('startCamBtn');
const flashBtn = document.getElementById('flashBtn');
const fileInput = document.getElementById('fileInput');
const scanMessage = document.getElementById('scanMessage');
const fillThresholdInput = document.getElementById('fillThreshold');
const thresholdVal = document.getElementById('thresholdVal');
const reviewCard = document.getElementById('reviewCard');
const geminiKeyInput = document.getElementById('geminiKeyInput');

// =========================================================
// 3. INITIALIZATION (OpenCV, Camera, Flash, Optional API Key)
// =========================================================
geminiKeyInput.value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
updateOcrBadge();

function updateOcrBadge() {
  const pill = document.getElementById('ocrStatus');
  const hasKey = !!(localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  if (hasKey) {
    pill.textContent = 'AI Handwriting ON';
    pill.className = 'pill pill-ready';
  } else {
    pill.textContent = 'Manual Entry (No API Key)';
    pill.className = 'pill pill-idle';
  }
}

document.getElementById('saveApiKeyBtn').addEventListener('click', () => {
  const k = geminiKeyInput.value.trim();
  if (k) {
    localStorage.setItem(GEMINI_KEY_STORAGE, k);
    updateOcrBadge();
    setStatus('AI Handwriting Reader enabled!', 'ok');
  }
});

document.getElementById('clearApiKeyBtn').addEventListener('click', () => {
  geminiKeyInput.value = '';
  localStorage.removeItem(GEMINI_KEY_STORAGE);
  updateOcrBadge();
  setStatus('API key cleared. Handwriting fields will be left clean for quick manual typing.', '');
});

window.onOpenCvReady = function () {
  if (typeof cv !== 'undefined') {
    if (cv.getBuildInformation) {
      markCvReady();
    } else {
      cv['onRuntimeInitialized'] = markCvReady;
    }
  }
};

function markCvReady() {
  cvReady = true;
  const pill = document.getElementById('cvStatus');
  pill.textContent = 'Vision Ready';
  pill.className = 'pill pill-ready';
  captureBtn.disabled = false;
}

fillThresholdInput.addEventListener('input', () => {
  thresholdVal.textContent = `${fillThresholdInput.value}%`;
});

startCamBtn.addEventListener('click', () => {
  if (currentStream) useFrontCamera = !useFrontCamera;
  startCamera();
});

if (flashBtn) {
  flashBtn.addEventListener('click', async () => {
    await toggleFlash(!torchEnabled);
  });
}

function updateFlashBtnUI(enabled, available = true) {
  if (!flashBtn) return;
  if (!currentStream || useFrontCamera || !available) {
    torchEnabled = false;
    flashBtn.disabled = true;
    flashBtn.textContent = available ? 'Flash: OFF' : 'Flash: N/A';
    flashBtn.className = 'btn btn-outline';
    return;
  }
  flashBtn.disabled = false;
  if (enabled) {
    flashBtn.textContent = 'Flash: ON';
    flashBtn.className = 'btn btn-flash-on';
  } else {
    flashBtn.textContent = 'Flash: OFF';
    flashBtn.className = 'btn btn-outline';
  }
}

async function tryApplyTorch(track, enable) {
  if (!track) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: enable }] });
    return true;
  } catch {
    return false;
  }
}

async function switchToTorchCapableBackCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return false;
  const prevTrack = currentStream?.getVideoTracks()?.[0];
  const prevDeviceId = prevTrack?.getSettings ? prevTrack.getSettings().deviceId : null;

  const devices = await navigator.mediaDevices.enumerateDevices();
  const videoInputs = devices.filter(d => d.kind === 'videoinput' && d.deviceId);
  if (videoInputs.length <= 1) return false;

  // Sort likely rear cameras first
  const candidates = videoInputs
    .filter(d => d.deviceId !== prevDeviceId)
    .sort((a, b) => {
      const rank = (lbl) => {
        const l = (lbl || '').toLowerCase();
        if (l.includes('back') || l.includes('rear') || l.includes('environment')) return l.includes('0') ? 0 : 1;
        if (l.includes('front') || l.includes('user')) return 3;
        return 2;
      };
      return rank(a.label) - rank(b.label);
    });

  // Stop current camera first because Android only allows one camera stream at a time
  if (currentStream) {
    currentStream.getTracks().forEach(t => t.stop());
    currentStream = null;
  }

  for (const dev of candidates) {
    let testStream = null;
    try {
      testStream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: dev.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
      const [track] = testStream.getVideoTracks();
      await new Promise(r => setTimeout(r, 450));
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const ok = caps.torch || await tryApplyTorch(track, true);
      if (ok) {
        await tryApplyTorch(track, true);
        currentStream = testStream;
        video.srcObject = currentStream;
        preferredBackDeviceId = dev.deviceId;
        return true;
      }
      testStream.getTracks().forEach(t => t.stop());
    } catch {
      if (testStream) testStream.getTracks().forEach(t => t.stop());
    }
  }

  // Restore original rear camera if none supported torch
  try {
    currentStream = await navigator.mediaDevices.getUserMedia({
      video: prevDeviceId
        ? { deviceId: { exact: prevDeviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
    video.srcObject = currentStream;
  } catch {
    // fallback handled by caller
  }
  return false;
}

async function toggleFlash(enable) {
  if (!currentStream || useFrontCamera) return;
  const [track] = currentStream.getVideoTracks();
  if (!track) return;

  flashBtn.disabled = true;
  flashBtn.textContent = enable ? 'Turning ON...' : 'Turning OFF...';

  // 1. Try directly on active rear track
  if (await tryApplyTorch(track, enable)) {
    torchEnabled = enable;
    updateFlashBtnUI(enable, true);
    setStatus(enable ? 'Flash ON — it will stay on for your entire sheet set.' : 'Flash turned OFF.', 'ok');
    return;
  }

  // 2. If turning ON failed, try probing other rear camera lenses (multi-camera Android phones)
  if (enable) {
    setStatus('Checking rear camera lenses for flash...', '');
    const switched = await switchToTorchCapableBackCamera();
    if (switched) {
      torchEnabled = true;
      updateFlashBtnUI(true, true);
      setStatus('Flash ON — it will stay on for your entire sheet set.', 'ok');
      return;
    }
  }

  // 3. Hardware/browser does not expose WebRTC torch
  torchEnabled = false;
  updateFlashBtnUI(false, false);
  setStatus('Flash cannot be controlled by this browser/device. (Supported on Android Google Chrome; iPhone Safari & laptop webcams block web flash control.)', 'error');
}

function scheduleFlashCapabilityChecks() {
  if (!currentStream || useFrontCamera) {
    updateFlashBtnUI(false, false);
    return;
  }

  // Keep button clickable while rear camera is active so user can still trigger lens probe
  updateFlashBtnUI(torchEnabled, true);

  [350, 1000].forEach((delay) => {
    setTimeout(async () => {
      if (!currentStream || useFrontCamera) return;
      const [track] = currentStream.getVideoTracks();
      if (!track) return;
      if (torchEnabled) {
        await tryApplyTorch(track, true);
        updateFlashBtnUI(true, true);
      }
    }, delay);
  });
}

video.addEventListener('playing', scheduleFlashCapabilityChecks);

async function startCamera() {
  try {
    if (currentStream) {
      currentStream.getTracks().forEach(t => t.stop());
    }

    const videoConstraints = useFrontCamera
      ? { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } }
      : preferredBackDeviceId
        ? { deviceId: { exact: preferredBackDeviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };

    currentStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    video.srcObject = currentStream;

    if (useFrontCamera) {
      torchEnabled = false;
      updateFlashBtnUI(false, false);
    } else {
      updateFlashBtnUI(torchEnabled, true);
      scheduleFlashCapabilityChecks();
    }

    setStatus('Camera active. Align full OMR sheet inside frame and tap Capture.', '');
  } catch (err) {
    preferredBackDeviceId = null;
    updateFlashBtnUI(false, false);
    setStatus('Camera unavailable or permission denied. You can still use "Upload Photo".', 'error');
  }
}

captureBtn.addEventListener('click', () => {
  if (!video.videoWidth) {
    setStatus('Camera not started yet. Tap "Start / Switch Camera" or "Upload Photo".', 'error');
    return;
  }
  captureCanvas.width = video.videoWidth;
  captureCanvas.height = video.videoHeight;
  const ctx = captureCanvas.getContext('2d');
  ctx.drawImage(video, 0, 0);
  processCapturedCanvas();
});

fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    captureCanvas.width = img.width;
    captureCanvas.height = img.height;
    const ctx = captureCanvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    processCapturedCanvas();
    fileInput.value = '';
  };
  img.src = URL.createObjectURL(file);
});

function setStatus(msg, type) {
  scanMessage.textContent = msg;
  scanMessage.className = 'hint-text ' + (type || '');
}

// =========================================================
// 4. CORE OMR COMPUTER VISION PIPELINE
// =========================================================
async function processCapturedCanvas() {
  if (!cvReady) {
    setStatus('Vision engine still loading, please wait a moment...', 'error');
    return;
  }

  setStatus('Scanning markers and bubbles...', '');

  let src = null, gray = null, warped = null;
  try {
    src = cv.imread(captureCanvas);
    const corners = findMarkerQuad(src);
    if (!corners) {
      setStatus('Could not detect all alignment markers. Ensure good light and all 15 black squares are visible.', 'error');
      return;
    }

    warped = warpSheet(src, corners);
    gray = new cv.Mat();
    cv.cvtColor(warped, gray, cv.COLOR_RGBA2GRAY);

    const thresholdRatio = parseInt(fillThresholdInput.value, 10) / 100;

    // 1. Auto-snap bubble blocks to printed circle contours
    const bubbleContours = extractBubbleContours(gray);

    // 2. Read Roll No (5 cols x 10 rows)
    const rollSpecs = buildRollSpecs();
    const rollOffset = estimateBlockOffset(rollSpecs, bubbleContours);
    applyOffset(rollSpecs, rollOffset);
    const rollResult = readRollNumber(gray, rollSpecs, thresholdRatio);

    // 3. Read Q1-Q6 (left block) & Q7-Q20 (right block)
    const leftSpecs = buildLeftQuestionSpecs();
    const leftOffset = estimateBlockOffset(leftSpecs, bubbleContours);
    applyOffset(leftSpecs, leftOffset);

    const rightSpecs = buildRightQuestionSpecs();
    const rightOffset = estimateBlockOffset(rightSpecs, bubbleContours);
    applyOffset(rightSpecs, rightOffset);

    const allQSpecs = [...leftSpecs, ...rightSpecs];
    currentScanResponses = readQuestions(gray, allQSpecs, thresholdRatio);

    // 4. Draw annotated preview
    drawAnnotatedPreview(warped, rollSpecs, allQSpecs, rollResult.markedCoords);

    // 5. Crop Name, Class, School cleanly
    cropHandwritingStrips(warped, gray);
    document.getElementById('inpRoll').value = rollResult.text;

    reviewCard.classList.remove('hidden');
    renderQuestionsEditor();
    updateScoreUI();
    reviewCard.scrollIntoView({ behavior: 'smooth' });

    await runTextRecognitionOnFields();
  } catch (err) {
    console.error(err);
    setStatus('Scan failed: ' + err.message, 'error');
  } finally {
    if (src) src.delete();
    if (gray) gray.delete();
    if (warped) warped.delete();
  }
}

function findMarkerQuad(src) {
  const maxDim = 1100;
  const scale = Math.min(1, maxDim / Math.max(src.cols, src.rows));
  const w = Math.round(src.cols * scale);
  const h = Math.round(src.rows * scale);

  const small = new cv.Mat();
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const bin = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  try {
    cv.resize(src, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.adaptiveThreshold(blur, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 41, 14);
    cv.findContours(bin, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    const imgArea = w * h;
    const minArea = imgArea * 0.00007;
    const maxArea = imgArea * 0.0028;
    const blobs = [];

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < minArea || area > maxArea) {
        cnt.delete();
        continue;
      }
      const rect = cv.boundingRect(cnt);
      const aspect = rect.width / rect.height;
      const fillRatio = area / (rect.width * rect.height);
      cnt.delete();

      if (aspect < 0.55 || aspect > 1.8 || fillRatio < 0.58) continue;

      const cx = Math.round(rect.x + rect.width / 2);
      const cy = Math.round(rect.y + rect.height / 2);
      const centerGray = gray.ucharPtr(cy, cx)[0];
      if (centerGray > 135) continue;

      blobs.push({ x: cx, y: cy, area, w: rect.width, h: rect.height });
    }

    if (blobs.length < 10) return null;

    const lines = [];
    const minLineLen = h * 0.25;

    for (let i = 0; i < blobs.length; i++) {
      for (let j = 0; j < blobs.length; j++) {
        if (i === j) continue;
        const a = blobs[i], b = blobs[j];
        if (b.y <= a.y + minLineLen) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (Math.abs(dx) > dy * 0.45) continue;

        const tol = len * 0.032;
        let matchedCount = 2;

        for (const t of [0.25, 0.5, 0.75]) {
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          if (blobs.some(c => Math.hypot(c.x - px, c.y - py) < tol)) {
            matchedCount++;
          }
        }

        if (matchedCount >= 4) {
          lines.push({ top: a, bot: b, len, cx: (a.x + b.x) / 2, matchedCount });
        }
      }
    }

    if (lines.length < 2) return null;

    const uniqueLines = [];
    lines.sort((p, q) => q.matchedCount - p.matchedCount || q.len - p.len);
    for (const ln of lines) {
      const dup = uniqueLines.some(u =>
        Math.hypot(u.top.x - ln.top.x, u.top.y - ln.top.y) < 18 &&
        Math.hypot(u.bot.x - ln.bot.x, u.bot.y - ln.bot.y) < 18
      );
      if (!dup) uniqueLines.push(ln);
    }

    let bestQuad = null;
    let bestScore = -1;

    for (let i = 0; i < uniqueLines.length; i++) {
      for (let j = 0; j < uniqueLines.length; j++) {
        if (i === j) continue;
        const L = uniqueLines[i], R = uniqueLines[j];
        if (R.cx <= L.cx) continue;

        const topW = Math.hypot(R.top.x - L.top.x, R.top.y - L.top.y);
        const botW = Math.hypot(R.bot.x - L.bot.x, R.bot.y - L.bot.y);
        const avgW = (topW + botW) / 2;
        const avgH = (L.len + R.len) / 2;

        const whRatio = avgW / avgH;
        if (whRatio < 0.55 || whRatio > 1.25) continue;
        if (Math.abs(L.len - R.len) / avgH > 0.25) continue;
        if (Math.abs(topW - botW) / avgW > 0.25) continue;

        let midHits = 0;
        const tol = avgH * 0.04;
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          const lx = L.top.x + t * (L.bot.x - L.top.x);
          const ly = L.top.y + t * (L.bot.y - L.top.y);
          const rx = R.top.x + t * (R.bot.x - R.top.x);
          const ry = R.top.y + t * (R.bot.y - R.top.y);
          const mx = lx + 0.49 * (rx - lx);
          const my = ly + 0.49 * (ry - ly);
          if (blobs.some(b => Math.hypot(b.x - mx, b.y - my) < tol)) {
            midHits++;
          }
        }

        const totalScore = (L.matchedCount + R.matchedCount) * 2 + midHits * 2 - Math.abs(whRatio - 0.84) * 3;
        if (midHits >= 3 && totalScore > bestScore) {
          bestScore = totalScore;
          bestQuad = {
            tl: { x: L.top.x / scale, y: L.top.y / scale },
            tr: { x: R.top.x / scale, y: R.top.y / scale },
            bl: { x: L.bot.x / scale, y: L.bot.y / scale },
            br: { x: R.bot.x / scale, y: R.bot.y / scale }
          };
        }
      }
    }

    return bestQuad;
  } finally {
    small.delete(); gray.delete(); blur.delete();
    bin.delete(); contours.delete(); hierarchy.delete();
  }
}

function warpSheet(src, corners) {
  const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    corners.tl.x, corners.tl.y,
    corners.tr.x, corners.tr.y,
    corners.bl.x, corners.bl.y,
    corners.br.x, corners.br.y
  ]);
  const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    MARKER_LEFT, MARKER_TOP,
    MARKER_LEFT + MARKER_W, MARKER_TOP,
    MARKER_LEFT, MARKER_TOP + MARKER_H,
    MARKER_LEFT + MARKER_W, MARKER_TOP + MARKER_H
  ]);

  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  const dst = new cv.Mat();
  try {
    cv.warpPerspective(
      src, dst, M,
      new cv.Size(WARP_W, WARP_H),
      cv.INTER_LINEAR, cv.BORDER_CONSTANT,
      new cv.Scalar(255, 255, 255, 255)
    );
    return dst;
  } finally {
    srcPts.delete(); dstPts.delete(); M.delete();
  }
}

// =========================================================
// 5. BUBBLE COORDINATE MODEL & AUTO-SNAP REFINEMENT
// =========================================================
function uvToPx(u, v) {
  return {
    x: MARKER_LEFT + u * MARKER_W,
    y: MARKER_TOP + v * MARKER_H
  };
}

function buildRollSpecs() {
  const colsU = [0.155, 0.210, 0.265, 0.320, 0.375];
  const specs = [];
  for (let c = 0; c < 5; c++) {
    for (let d = 0; d < 10; d++) {
      const v = 0.095 + d * 0.050;
      const p = uvToPx(colsU[c], v);
      specs.push({ col: c, digit: d, x: p.x, y: p.y, r: 15 });
    }
  }
  return specs;
}

function buildLeftQuestionSpecs() {
  const optsU = [0.165, 0.220, 0.275, 0.330];
  const specs = [];
  for (let q = 1; q <= 6; q++) {
    const v = 0.750 + (q - 1) * 0.050;
    for (let o = 0; o < 4; o++) {
      const p = uvToPx(optsU[o], v);
      specs.push({ q, opt: OPTIONS[o], x: p.x, y: p.y, r: 15 });
    }
  }
  return specs;
}

function buildRightQuestionSpecs() {
  const optsU = [0.640, 0.700, 0.760, 0.820];
  const vMap = {
    7: 0.048, 8: 0.098, 9: 0.148, 10: 0.198,
    11: 0.300, 12: 0.350, 13: 0.400, 14: 0.450, 15: 0.500,
    16: 0.600, 17: 0.650, 18: 0.700, 19: 0.750, 20: 0.800
  };
  const specs = [];
  for (let q = 7; q <= 20; q++) {
    for (let o = 0; o < 4; o++) {
      const p = uvToPx(optsU[o], vMap[q]);
      specs.push({ q, opt: OPTIONS[o], x: p.x, y: p.y, r: 15 });
    }
  }
  return specs;
}

function extractBubbleContours(gray) {
  const bin = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const found = [];
  try {
    cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 31, 10);
    cv.findContours(bin, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const rect = cv.boundingRect(cnt);
      cnt.delete();
      if (rect.width < 18 || rect.width > 42 || rect.height < 18 || rect.height > 42) continue;
      const asp = rect.width / rect.height;
      if (asp < 0.72 || asp > 1.38) continue;
      found.push({
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2
      });
    }
    return found;
  } finally {
    bin.delete(); contours.delete(); hierarchy.delete();
  }
}

function estimateBlockOffset(specs, detectedCircles) {
  const dxs = [], dys = [];
  const maxDist = 26;
  for (const s of specs) {
    let best = null, bestD = maxDist;
    for (const c of detectedCircles) {
      const d = Math.hypot(c.x - s.x, c.y - s.y);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) {
      dxs.push(best.x - s.x);
      dys.push(best.y - s.y);
    }
  }
  if (dxs.length < 6) return { dx: 0, dy: 0 };
  dxs.sort((a, b) => a - b);
  dys.sort((a, b) => a - b);
  return {
    dx: dxs[Math.floor(dxs.length / 2)],
    dy: dys[Math.floor(dys.length / 2)]
  };
}

function applyOffset(specs, offset) {
  for (const s of specs) {
    s.x += offset.dx;
    s.y += offset.dy;
  }
}

function measureBubbleFill(gray, cx, cy, r) {
  const innerR = Math.round(r * 0.62);
  const bgInner = Math.round(r * 1.25);
  const bgOuter = Math.round(r * 1.65);

  const x0 = Math.max(0, Math.round(cx - bgOuter));
  const y0 = Math.max(0, Math.round(cy - bgOuter));
  const x1 = Math.min(gray.cols - 1, Math.round(cx + bgOuter));
  const y1 = Math.min(gray.rows - 1, Math.round(cy + bgOuter));

  let innerSum = 0, innerCnt = 0;
  const bgVals = [];

  for (let y = y0; y <= y1; y++) {
    const rowPtr = gray.ucharPtr(y);
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const val = rowPtr[x];
      if (d <= innerR) {
        innerSum += val;
        innerCnt++;
      } else if (d >= bgInner && d <= bgOuter) {
        bgVals.push(val);
      }
    }
  }

  if (innerCnt === 0 || bgVals.length === 0) return 0;
  bgVals.sort((a, b) => a - b);
  const bgRef = bgVals[Math.floor(bgVals.length * 0.75)];
  const innerMean = innerSum / innerCnt;
  return (bgRef - innerMean) / Math.max(bgRef, 45);
}

function readRollNumber(gray, rollSpecs, threshold) {
  let text = '';
  const markedCoords = [];
  let anyMarked = false;

  for (let c = 0; c < 5; c++) {
    const colBubbles = rollSpecs.filter(s => s.col === c);
    let best = null;
    let bestScore = threshold;
    const colFilled = [];

    for (const b of colBubbles) {
      const score = measureBubbleFill(gray, b.x, b.y, b.r);
      if (score >= threshold) {
        colFilled.push({ b, score });
        if (score >= bestScore) {
          bestScore = score;
          best = b;
        }
      }
    }

    if (colFilled.length === 1) {
      text += String(colFilled[0].b.digit);
      markedCoords.push(colFilled[0].b);
      anyMarked = true;
    } else if (colFilled.length > 1) {
      text += String(best.digit);
      colFilled.forEach(item => markedCoords.push(item.b));
      anyMarked = true;
    } else {
      text += '?';
    }
  }

  if (!anyMarked) return { text: 'MI', markedCoords: [] };
  if (text.includes('?')) text = text.replace(/\?/g, '');
  return { text: text || 'MI', markedCoords };
}

function readQuestions(gray, qSpecs, threshold) {
  const responses = {};
  for (let q = 1; q <= 20; q++) {
    const items = qSpecs.filter(s => s.q === q);
    const marked = [];
    for (const item of items) {
      const score = measureBubbleFill(gray, item.x, item.y, item.r);
      if (score >= threshold) {
        marked.push(item.opt);
      }
    }
    responses[q] = marked;
  }
  return responses;
}

// =========================================================
// 6. SCORING & ANNOTATED PREVIEW
// =========================================================
function evaluateResponses(responses) {
  let correct = 0;
  let incorrect = 0;
  let unattempted = 0;
  let totalScore = 0;
  const perQuestion = {};

  for (let q = 1; q <= 20; q++) {
    const marked = responses[q] || [];
    const ans = ANSWER_KEY[q];

    if (marked.length === 0) {
      unattempted++;
      perQuestion[q] = { status: 'unattempted', delta: 0 };
    } else if (marked.length === 1) {
      if (marked[0] === ans) {
        correct++;
        totalScore += 1;
        perQuestion[q] = { status: 'correct', delta: 1 };
      } else {
        incorrect++;
        totalScore -= 0.25;
        perQuestion[q] = { status: 'wrong', delta: -0.25 };
      }
    } else {
      if (marked.includes(ans)) {
        unattempted++;
        perQuestion[q] = { status: 'multi-zero', delta: 0 };
      } else {
        incorrect++;
        totalScore -= 0.25;
        perQuestion[q] = { status: 'wrong', delta: -0.25 };
      }
    }
  }

  return {
    correct,
    incorrect,
    unattempted,
    totalScore: Math.round(totalScore * 100) / 100,
    perQuestion
  };
}

function drawAnnotatedPreview(warped, rollSpecs, qSpecs, rollMarked) {
  const display = warped.clone();
  try {
    const evalRes = evaluateResponses(currentScanResponses);

    for (const s of rollSpecs) {
      cv.circle(display, new cv.Point(Math.round(s.x), Math.round(s.y)), s.r, new cv.Scalar(180, 210, 255, 255), 1);
    }
    for (const m of rollMarked) {
      cv.circle(display, new cv.Point(Math.round(m.x), Math.round(m.y)), m.r + 2, new cv.Scalar(37, 99, 235, 255), 3);
    }

    for (const s of qSpecs) {
      const marked = (currentScanResponses[s.q] || []).includes(s.opt);
      const qStatus = evalRes.perQuestion[s.q].status;

      if (marked) {
        let color = new cv.Scalar(220, 38, 38, 255);
        if (qStatus === 'correct') color = new cv.Scalar(22, 163, 74, 255);
        else if (qStatus === 'multi-zero') color = new cv.Scalar(234, 88, 12, 255);
        cv.circle(display, new cv.Point(Math.round(s.x), Math.round(s.y)), s.r + 2, color, 4);
      } else if (s.opt === ANSWER_KEY[s.q] && qStatus !== 'correct') {
        cv.circle(display, new cv.Point(Math.round(s.x), Math.round(s.y)), s.r, new cv.Scalar(20, 184, 166, 255), 2);
      } else {
        cv.circle(display, new cv.Point(Math.round(s.x), Math.round(s.y)), s.r, new cv.Scalar(200, 200, 200, 255), 1);
      }
    }

    cv.imshow(annotatedCanvas, display);
  } finally {
    display.delete();
  }
}

// =========================================================
// 7. HANDWRITING CROPS & OPTIONAL AI VISION READER
// =========================================================
function detectBaselineY(gray, vMin, vMax, uMin, uMax, defaultV) {
  const pTop = uvToPx(uMin, vMin);
  const pBot = uvToPx(uMax, vMax);
  const x0 = Math.max(0, Math.round(pTop.x));
  const x1 = Math.min(gray.cols - 1, Math.round(pBot.x));
  const y0 = Math.max(0, Math.round(pTop.y));
  const y1 = Math.min(gray.rows - 1, Math.round(pBot.y));

  let bestY = Math.round(uvToPx(0, defaultV).y);
  let bestScore = -1;

  for (let y = y0; y <= y1; y++) {
    const rowPtr = gray.ucharPtr(y);
    let darkCount = 0;
    for (let x = x0; x <= x1; x++) {
      if (rowPtr[x] < 165) darkCount++;
    }
    if (darkCount > (x1 - x0) * 0.45 && darkCount > bestScore) {
      bestScore = darkCount;
      bestY = y;
    }
  }
  return bestY;
}

function cropRectToCanvas(warped, x0, y0, x1, y1, targetCanvasId) {
  const sx = Math.max(0, Math.round(x0));
  const sy = Math.max(0, Math.round(y0));
  const sw = Math.min(warped.cols - sx, Math.max(10, Math.round(x1 - sx)));
  const sh = Math.min(warped.rows - sy, Math.max(10, Math.round(y1 - sy)));

  const roi = warped.roi(new cv.Rect(sx, sy, sw, sh));
  const outCanvas = document.getElementById(targetCanvasId);
  try {
    cv.imshow(outCanvas, roi);
  } finally {
    roi.delete();
  }
}

function cropHandwritingStrips(warped, gray) {
  const nameLineY = detectBaselineY(gray, -0.148, -0.098, 0.02, 0.72, -0.120);
  const schoolLineY = detectBaselineY(gray, -0.096, -0.048, 0.02, 0.85, -0.072);

  const lineHeight = 44;
  const descenderPad = 8;

  const nameLeft = uvToPx(-0.055, 0).x;
  const nameRight = uvToPx(0.76, 0).x;
  cropRectToCanvas(warped, nameLeft, nameLineY - lineHeight, nameRight, nameLineY + descenderPad, 'cropName');

  const classLeft = uvToPx(1.07, 0).x;
  const classRight = uvToPx(1.34, 0).x;
  cropRectToCanvas(warped, classLeft, nameLineY - lineHeight, classRight, nameLineY + descenderPad, 'cropClass');

  const schoolLeft = uvToPx(-0.055, 0).x;
  const schoolRight = uvToPx(0.95, 0).x;
  cropRectToCanvas(warped, schoolLeft, schoolLineY - lineHeight, schoolRight, schoolLineY + descenderPad, 'cropSchool');
}

async function recognizeWithOptionalGemini(apiKey) {
  const toBase64 = (id) => document.getElementById(id).toDataURL('image/png').split(',')[1];
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    contents: [{
      parts: [
        {
          text: "Transcribe the handwritten text in these 3 cropped OMR form strips (Image 1: Student Name, Image 2: Class, Image 3: School). IMPORTANT: Transcribe literally character-by-character as written; DO NOT auto-correct or change spelling of names or schools. Ignore any stray printed label fragments. If a strip has no handwriting, return empty string \"\". Return ONLY valid JSON: {\"name\":\"...\",\"className\":\"...\",\"school\":\"...\"}"
        },
        { inline_data: { mime_type: 'image/png', data: toBase64('cropName') } },
        { inline_data: { mime_type: 'image/png', data: toBase64('cropClass') } },
        { inline_data: { mime_type: 'image/png', data: toBase64('cropSchool') } }
      ]
    }],
    generationConfig: {
      responseMimeType: 'application/json'
    }
  };

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!resp.ok) {
    const errBody = await resp.text();
    throw new Error(`API ${resp.status}: ${errBody.slice(0, 120)}`);
  }

  const data = await resp.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return JSON.parse(text);
}

async function runTextRecognitionOnFields() {
  const apiKey = (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  const inpName = document.getElementById('inpName');
  const inpClass = document.getElementById('inpClass');
  const inpSchool = document.getElementById('inpSchool');

  if (!apiKey) {
    inpName.value = '';
    inpClass.value = '';
    inpSchool.value = '';
    setStatus('Bubbles & score ready! Type Name, Class, School from the previews (or paste a free Gemini key above for automatic handwriting reading).', 'ok');
    return;
  }

  const pill = document.getElementById('ocrStatus');
  try {
    pill.textContent = 'AI Reading...';
    pill.className = 'pill pill-loading';
    setStatus('Bubbles scanned! Reading handwritten Name, Class, School via AI...', '');

    const parsed = await recognizeWithOptionalGemini(apiKey);
    inpName.value = (parsed.name || '').trim();
    inpClass.value = (parsed.className || '').trim();
    inpSchool.value = (parsed.school || '').trim();

    pill.textContent = 'AI Handwriting ON';
    pill.className = 'pill pill-ready';
    setStatus('Scan complete! Verify fields and tap Save.', 'ok');
  } catch (err) {
    console.error('Gemini OCR failed:', err);
    inpName.value = '';
    inpClass.value = '';
    inpSchool.value = '';
    pill.textContent = 'AI Error (Check Key)';
    pill.className = 'pill pill-loading';
    setStatus('Bubbles scanned, but AI handwriting read failed (' + err.message + '). You can type Name/Class/School manually.', 'error');
  }
}

// =========================================================
// 8. INTERACTIVE QUESTIONS EDITOR & SAVE LOGIC
// =========================================================
function renderQuestionsEditor() {
  const grid = document.getElementById('questionsGrid');
  grid.innerHTML = '';
  const evalRes = evaluateResponses(currentScanResponses);

  for (let q = 1; q <= 20; q++) {
    const item = document.createElement('div');
    const st = evalRes.perQuestion[q].status;
    item.className = 'q-item ' + (
      st === 'correct' ? 'q-correct' :
      st === 'wrong' ? 'q-wrong' :
      st === 'multi-zero' ? 'q-multi-zero' : ''
    );

    const label = document.createElement('span');
    label.className = 'q-num';
    label.textContent = `Q${q}`;
    item.appendChild(label);

    const optsWrap = document.createElement('div');
    optsWrap.className = 'q-opts';

    for (const opt of OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn' + ((currentScanResponses[q] || []).includes(opt) ? ' selected' : '');
      btn.textContent = opt;
      btn.addEventListener('click', () => {
        const arr = currentScanResponses[q] || [];
        if (arr.includes(opt)) {
          currentScanResponses[q] = arr.filter(x => x !== opt);
        } else {
          currentScanResponses[q] = [...arr, opt];
        }
        renderQuestionsEditor();
        updateScoreUI();
      });
      optsWrap.appendChild(btn);
    }

    item.appendChild(optsWrap);
    grid.appendChild(item);
  }
}

function updateScoreUI() {
  const res = evaluateResponses(currentScanResponses);
  document.getElementById('cntCorrect').textContent = res.correct;
  document.getElementById('cntIncorrect').textContent = res.incorrect;
  document.getElementById('cntUnattempted').textContent = res.unattempted;
  document.getElementById('cntTotal').textContent = res.totalScore;
  document.getElementById('scoreBadge').textContent = `Score: ${res.totalScore}`;
}

function cleanOrMI(val) {
  const trimmed = (val || '').trim();
  return trimmed === '' ? 'MI' : trimmed;
}

document.getElementById('saveRecordBtn').addEventListener('click', () => {
  const res = evaluateResponses(currentScanResponses);
  const record = {
    id: Date.now(),
    rollNo: cleanOrMI(document.getElementById('inpRoll').value),
    name: cleanOrMI(document.getElementById('inpName').value),
    className: cleanOrMI(document.getElementById('inpClass').value),
    school: cleanOrMI(document.getElementById('inpSchool').value),
    correct: res.correct,
    incorrect: res.incorrect,
    unattempted: res.unattempted,
    totalScore: res.totalScore
  };

  records.push(record);
  saveRecords();
  renderRecordsTable();

  reviewCard.classList.add('hidden');
  setStatus(`Saved "${record.name}" (Score: ${record.totalScore}). Ready for next sheet.`, 'ok');
  document.getElementById('scannerCard').scrollIntoView({ behavior: 'smooth' });
});

document.getElementById('discardBtn').addEventListener('click', () => {
  reviewCard.classList.add('hidden');
  setStatus('Scan discarded. Ready for next sheet.', '');
});

// =========================================================
// 9. RECORDS STORAGE, TOP 10 ANALYSIS & EXCEL EXPORT
// =========================================================
function loadRecords() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveRecords() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
}

function getSortedTop10() {
  return [...records]
    .sort((a, b) =>
      b.totalScore - a.totalScore ||
      b.correct - a.correct ||
      a.incorrect - b.incorrect
    )
    .slice(0, 10);
}

function renderRecordsTable() {
  const tbody = document.getElementById('recordsBody');
  const top10Body = document.getElementById('top10Body');
  const exportBtn = document.getElementById('exportExcelBtn');
  document.getElementById('recordCount').textContent = records.length;

  exportBtn.disabled = records.length === 0;

  if (records.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No sheets scanned yet.</td></tr>';
    top10Body.innerHTML = '<tr><td colspan="6" class="empty-cell">Scan sheets to see Top 10 analysis.</td></tr>';
    return;
  }

  tbody.innerHTML = '';
  records.forEach((r, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td>${escapeHtml(r.rollNo)}</td>
      <td>${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.className)}</td>
      <td>${escapeHtml(r.school)}</td>
      <td>${r.correct}</td>
      <td>${r.incorrect}</td>
      <td>${r.unattempted}</td>
      <td><strong>${r.totalScore}</strong></td>
      <td><button class="del-btn" data-id="${r.id}">Delete</button></td>
    `;
    tr.querySelector('.del-btn').addEventListener('click', () => {
      records = records.filter(item => item.id !== r.id);
      saveRecords();
      renderRecordsTable();
    });
    tbody.appendChild(tr);
  });

  const top10 = getSortedTop10();
  top10Body.innerHTML = '';
  top10.forEach((r, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>#${idx + 1}</strong></td>
      <td>${escapeHtml(r.rollNo)}</td>
      <td>${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.className)}</td>
      <td>${escapeHtml(r.school)}</td>
      <td><strong>${r.totalScore}</strong></td>
    `;
    top10Body.appendChild(tr);
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

document.getElementById('clearAllBtn').addEventListener('click', () => {
  if (records.length === 0) return;
  if (confirm('Clear all saved student records? Make sure you downloaded the Excel sheet first.')) {
    records = [];
    saveRecords();
    renderRecordsTable();
  }
});

document.getElementById('exportExcelBtn').addEventListener('click', () => {
  if (records.length === 0) return;

  const aoa = [
    ['Roll No', 'Name', 'Class', 'School', 'Correct', 'Incorrect', 'Unattempted', 'Total Score']
  ];

  for (const r of records) {
    aoa.push([
      r.rollNo || 'MI',
      r.name || 'MI',
      r.className || 'MI',
      r.school || 'MI',
      r.correct,
      r.incorrect,
      r.unattempted,
      r.totalScore
    ]);
  }

  aoa.push([]);
  aoa.push([]);

  const scores = records.map(r => r.totalScore);
  const highest = Math.max(...scores);
  const avg = Math.round((scores.reduce((s, x) => s + x, 0) / scores.length) * 100) / 100;

  aoa.push(['QUIZ ANALYSIS — TOP 10 STUDENTS']);
  aoa.push(['Total Students Scanned', records.length, 'Highest Score', highest, 'Average Score', avg]);
  aoa.push([]);
  aoa.push(['Rank', 'Roll No', 'Name', 'Class', 'School', 'Correct', 'Incorrect', 'Unattempted', 'Total Score']);

  const top10 = getSortedTop10();
  top10.forEach((r, idx) => {
    aoa.push([
      idx + 1,
      r.rollNo || 'MI',
      r.name || 'MI',
      r.className || 'MI',
      r.school || 'MI',
      r.correct,
      r.incorrect,
      r.unattempted,
      r.totalScore
    ]);
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 24 },
    { wch: 14 },
    { wch: 24 },
    { wch: 14 },
    { wch: 12 },
    { wch: 13 },
    { wch: 13 },
    { wch: 13 }
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Gitanushilanam 2026');
  XLSX.writeFile(wb, 'Gitanushilanam_2026_Results.xlsx');
});

renderRecordsTable();
