import { GestureTracker } from "./gestures.js";

const MEDIAPIPE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0";
const HOLD_MS = 1500; // Keeps a GIF up after a quick gesture such as a nod.
const PREVIEW_MS = 3000;

const GESTURES = {
  tuff: { name: "Tuff", gif: "tuff" },
  thinking: { name: "Thinking", gif: "thinking" },
  idea: { name: "Idea", gif: "idea" },
  blink: { name: "Nod", gif: "blink" },
  tongue: { name: "Mouth open", gif: "tongue" },
  hands_up: { name: "Hands up", gif: "hands_up" },
  rubbing: { name: "Rubbing hands", gif: "rubbing_hands" },
};

const $ = (id) => document.getElementById(id);
const video = $("video");
const overlay = $("overlay");
const pen = overlay.getContext("2d");
const gif = $("gif");
const gifEmpty = $("gif-empty");
const label = $("label");
const startButton = $("start");
const stopButton = $("stop");
const message = $("message");
const newTab = $("new-tab");
const moves = [...document.querySelectorAll("[data-gesture]")];

const tracker = new GestureTracker();
const gifBlobs = new Map();
let models = null;
let stream = null;
let shown = "neutral";
let holdUntil = 0;
let lastVideoTime = -1;
let gifUrl = null;

// ---------- GIF panel ----------

function show(gesture) {
  if (gesture === shown) return;
  shown = gesture;
  if (gifUrl) URL.revokeObjectURL(gifUrl);
  gifUrl = null;

  const entry = GESTURES[gesture];
  gif.hidden = !entry;
  gifEmpty.hidden = Boolean(entry);
  label.textContent = entry ? entry.name : "Nothing yet";
  for (const move of moves) move.classList.toggle("on", move.dataset.gesture === gesture);

  if (!entry) {
    gif.removeAttribute("src");
    return;
  }
  // A new object URL makes the GIF start from its first frame.
  const blob = gifBlobs.get(entry.gif);
  if (blob) gifUrl = URL.createObjectURL(blob);
  gif.src = gifUrl ?? `assets/${entry.gif}.gif`;
  gif.alt = `${entry.name} reaction`;
}

async function preloadGifs() {
  await Promise.allSettled(
    Object.values(GESTURES).map(async ({ gif: file }) => {
      if (gifBlobs.has(file)) return;
      const response = await fetch(`assets/${file}.gif`);
      if (response.ok) gifBlobs.set(file, await response.blob());
    }),
  );
}

// ---------- Detection ----------

async function loadModels() {
  const { FaceLandmarker, HandLandmarker, FilesetResolver } = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);

  const create = async (Task, file, extra) => {
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: `assets/models/${file}`, delegate },
      runningMode: "VIDEO",
      ...extra,
    });
    try {
      return await Task.createFromOptions(fileset, options("GPU"));
    } catch (error) {
      console.warn("GPU detection is unavailable, using the CPU.", error);
      return Task.createFromOptions(fileset, options("CPU"));
    }
  };

  const face = await create(FaceLandmarker, "face_landmarker.task", { numFaces: 1 });
  const hand = await create(HandLandmarker, "hand_landmarker.task", { numHands: 2 });
  return { face, hand, connections: HandLandmarker.HAND_CONNECTIONS };
}

function drawHands(hands) {
  const { width, height } = overlay;
  pen.clearRect(0, 0, width, height);
  pen.lineWidth = Math.max(2, width / 200);
  pen.strokeStyle = "#d6e264";
  pen.fillStyle = "#d8412f";
  for (const hand of hands) {
    pen.beginPath();
    for (const { start, end } of models.connections) {
      pen.moveTo(hand[start].x * width, hand[start].y * height);
      pen.lineTo(hand[end].x * width, hand[end].y * height);
    }
    pen.stroke();
    for (const point of hand) {
      pen.beginPath();
      pen.arc(point.x * width, point.y * height, pen.lineWidth * 1.3, 0, Math.PI * 2);
      pen.fill();
    }
  }
}

function tick() {
  if (!stream) return;
  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const now = performance.now();
    try {
      const face = models.face.detectForVideo(video, now).faceLandmarks[0] ?? null;
      const hands = models.hand.detectForVideo(video, now).landmarks;
      drawHands(hands);

      const gesture = tracker.update(face, hands, now, video.videoWidth / video.videoHeight);
      if (gesture !== "neutral") {
        show(gesture);
        holdUntil = Math.max(holdUntil, now + HOLD_MS);
      } else if (now > holdUntil) {
        show("neutral");
      }
    } catch (error) {
      console.error(error);
      stop();
      say("Detection stopped unexpectedly. Start the camera to try again.");
      return;
    }
  }
  requestAnimationFrame(tick);
}

// ---------- Camera ----------

function say(text, { offerNewTab = false } = {}) {
  message.textContent = text;
  newTab.hidden = !offerNewTab;
}

function setState(state) {
  document.body.dataset.state = state;
  startButton.disabled = state === "loading";
  startButton.textContent = state === "loading" ? "Getting ready" : "Start camera";
  stopButton.hidden = state !== "running";
}

function explain(error) {
  const embedded = window.self !== window.top;
  switch (error.name) {
    case "NotAllowedError":
      return embedded
        ? ["The camera is blocked inside this preview. Open the page in its own tab.", { offerNewTab: true }]
        : ["Camera access is blocked. Allow it from the address bar, then start again."];
    case "NotFoundError":
      return ["No camera found. Plug one in, then start again."];
    case "NotReadableError":
      return ["Another app is using the camera. Close it, then start again."];
    default:
      return ["The detector didn't load. Check your connection, then start again."];
  }
}

async function start() {
  setState("loading");
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("idle");
      say("This browser can't use the camera here. Open the page over https in a current browser.");
      return;
    }
    say("Waiting for camera permission.");
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });
    stream.getVideoTracks()[0].addEventListener("ended", () => {
      stop();
      say("The camera was disconnected. Start it again when it's back.");
    });
    video.srcObject = stream;
    await video.play();
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;

    say("Loading the detector. The first time takes a little longer.");
    preloadGifs();
    models ??= await loadModels();
    if (!stream) return; // Camera was unplugged while loading.

    tracker.reset();
    holdUntil = 0;
    show("neutral");
    say("");
    setState("running");
    requestAnimationFrame(tick);
  } catch (error) {
    console.error(error);
    stop();
    say(...explain(error));
  }
}

function stop() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
  pen.clearRect(0, 0, overlay.width, overlay.height);
  tracker.reset();
  show("neutral");
  say("");
  setState("idle");
}

startButton.addEventListener("click", start);
stopButton.addEventListener("click", stop);
newTab.href = window.location.href;

for (const move of moves) {
  move.addEventListener("click", () => {
    show(move.dataset.gesture);
    holdUntil = performance.now() + PREVIEW_MS;
  });
}

setState("idle");
