import { useState, useEffect, useCallback, useRef } from "react";
import { GoogleGenAI } from "@google/genai";
// ─── Dummy health profile ────────────────────────────────────────────────────
const HEALTH_PROFILE = {
  conditions: ["type 2 diabetes", "hypertension"],
  restrictions: ["low-sodium", "low-glycemic"],
  allergies: ["shellfish", "peanuts"],
  dailyLimits: { sodium_mg: 1500, sugar_g: 30, carbs_g: 130 },
};

// ─── useCamera ───────────────────────────────────────────────────────────────
function useCamera() {
  const videoRef = useRef(null);
  const [stream, setStream] = useState(null);
  const [error, setError] = useState(null);

  const startCamera = useCallback(async () => {
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      videoRef.current.srcObject = s;
      setStream(s);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const stopCamera = useCallback(() => {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  }, [stream]);

  const capturePhoto = useCallback(() => {
    const canvas = document.createElement("canvas");
    canvas.width = videoRef.current.videoWidth;
    canvas.height = videoRef.current.videoHeight;
    canvas.getContext("2d").drawImage(videoRef.current, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.85);
  }, []);

  return { videoRef, stream, error, startCamera, stopCamera, capturePhoto };
}

// ─── useSpeech ───────────────────────────────────────────────────────────────
function useSpeech() {
  const synth = useRef(window.speechSynthesis);

  useEffect(() => {
    // warm up voices on iOS
    synth.current.getVoices();
  }, []);

  const speak = useCallback((text) => {
    if (!synth.current) return;
    synth.current.cancel();
    // split into sentences to fix Android cut-off bug
    const chunks = text.match(/[^.!?]+[.!?]*/g) ?? [text];
    chunks.forEach((chunk) => {
      const u = new SpeechSynthesisUtterance(chunk.trim());
      u.rate = 0.92;
      u.lang = "en-US";
      synth.current.speak(u);
    });
  }, []);

  const stop = useCallback(() => synth.current?.cancel(), []);
  const isSupported = "speechSynthesis" in window;

  return { speak, stop, isSupported };
}

const ai = new GoogleGenAI({
  apiKey: import.meta.env.VITE_GEMINI_API_KEY,
});

// ─── sendToAI ────────────────────────────────────────────────────────────────
async function fetchWithRetry(url, options, retries = 3) {
  for (let i = 0; i < retries; i++) {
    const res = await fetch(url, options);

    if (res.ok) return res;

    // Retry only if Gemini is temporarily busy
    if (res.status === 503) {
      console.log(`Gemini busy. Retry ${i + 1}/${retries}`);
      await new Promise(resolve => setTimeout(resolve, 2000 * (i + 1)));
      continue;
    }

    const error = await res.text();
    throw new Error(error);
  }

  throw new Error("Gemini servers are busy. Please try again in a few seconds.");
}

async function sendToAI(base64) {
  const imageData = base64.split(",")[1];

  const prompt = `
You are a nutrition advisor.

Health profile:
${JSON.stringify(HEALTH_PROFILE, null, 2)}

Analyze the food.

Return ONLY JSON:

{
  "verdict":"green|yellow|red",
  "foodName":"",
  "reason":"",
  "alternative":""
}
`;

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: [
      {
        role: "user",
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType: "image/jpeg",
              data: imageData,
            },
          },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      temperature: 0.2,
    },
  });

  return JSON.parse(response.text);
}

// ─── VerdictCard ─────────────────────────────────────────────────────────────
const VERDICT_CONFIG = {
  green:  { bg: "#EAF3DE", border: "#3B6D11", text: "#27500A", icon: "✓", label: "Good choice"   },
  yellow: { bg: "#FAEEDA", border: "#854F0B", text: "#633806", icon: "!", label: "Caution"        },
  red:    { bg: "#FCEBEB", border: "#A32D2D", text: "#791F1F", icon: "✕", label: "Avoid this"     },
};

function VerdictCard({ result, onRescan }) {
  const cfg = VERDICT_CONFIG[result.verdict];
  return (
    <div style={{ borderRadius: 16, border: `2px solid ${cfg.border}`,
                  background: cfg.bg, padding: "1.25rem", marginTop: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
        <div style={{ width: 40, height: 40, borderRadius: "50%", background: cfg.border,
                      color: "#fff", display: "flex", alignItems: "center",
                      justifyContent: "center", fontSize: 20, fontWeight: 500 }}>
          {cfg.icon}
        </div>
        <div>
          <p style={{ margin: 0, fontWeight: 500, fontSize: 17, color: cfg.text }}>{cfg.label}</p>
          <p style={{ margin: 0, fontSize: 13, color: cfg.text, opacity: 0.8 }}>{result.foodName}</p>
        </div>
      </div>

      <p style={{ margin: "0 0 8px", fontSize: 14, color: cfg.text, lineHeight: 1.6 }}>
        {result.reason}
      </p>

      {result.alternative && (
        <div style={{ background: "rgba(255,255,255,0.55)", borderRadius: 8,
                      padding: "8px 12px", fontSize: 13, color: cfg.text }}>
          <strong>Try instead:</strong> {result.alternative}
        </div>
      )}

      <button onClick={onRescan}
        style={{ marginTop: 14, width: "100%", padding: "10px 0", borderRadius: 8,
                 border: `1px solid ${cfg.border}`, background: "transparent",
                 color: cfg.text, fontSize: 14, cursor: "pointer" }}>
        Scan another food
      </button>
    </div>
  );
}

// ─── LoadingState ─────────────────────────────────────────────────────────────
function LoadingState({ photo }) {
  return (
    <div style={{ textAlign: "center", padding: "1.5rem 0" }}>
      {photo && (
        <img src={photo} alt="captured food"
          style={{ width: "100%", borderRadius: 12, marginBottom: 16, maxHeight: 260, objectFit: "cover" }} />
      )}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center",
                    gap: 10, color: "var(--text-secondary)", fontSize: 14 }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
          style={{ animation: "spin 1s linear infinite" }}>
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25"/>
          <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
        </svg>
        Analysing your food...
      </div>
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const { videoRef, stream, error, startCamera, stopCamera, capturePhoto } = useCamera();
  const { speak, stop, isSupported } = useSpeech();

  const [phase, setPhase]   = useState("idle");   // idle | camera | loading | result | error
  const [photo, setPhoto]   = useState(null);
  const [result, setResult] = useState(null);
  const [apiError, setApiError] = useState(null);

  // Build the spoken verdict message
  const buildSpeech = (r) => {
    const msgs = {
      green:  `Good choice. ${r.reason}`,
      yellow: `Caution. ${r.reason}${r.alternative ? ` Try ${r.alternative} instead.` : ""}`,
      red:    `Avoid this. ${r.reason}${r.alternative ? ` A better option is ${r.alternative}.` : ""}`,
    };
    return msgs[r.verdict];
  };

  // Single tap handler — camera capture → Claude → speech (one gesture chain for iOS)
  const handleScan = async () => {
    const base64 = capturePhoto();
    setPhoto(base64);
    stopCamera();
    setPhase("loading");

    try {
      const r = await sendToAI(base64);
      setResult(r);
      setPhase("result");
      // speak is called here — still within the originating gesture chain
      speak(buildSpeech(r));
    } catch (err) {
      setApiError(err.message);
      setPhase("error");
    }
  };

  const handleRescan = () => {
    stop();
    setPhoto(null);
    setResult(null);
    setApiError(null);
    setPhase("idle");
  };

  const handleOpenCamera = async () => {
    setPhase("camera");
    await startCamera();
  };

  return (
    <div style={{ maxWidth: 420, margin: "0 auto", padding: "1rem",
                  fontFamily: "system-ui, sans-serif", color: "var(--text-primary, #1a1a1a)" }}>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>

      {/* Header */}
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 20, fontWeight: 500, margin: "0 0 2px" }}>NutriScan</h1>
        <p style={{ fontSize: 13, color: "var(--text-secondary, #666)", margin: 0 }}>
          Diabetic · low-sodium profile
        </p>
      </div>

      {/* Idle */}
      {phase === "idle" && (
        <div style={{ textAlign: "center", padding: "2rem 0" }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>📷</div>
          <p style={{ fontSize: 15, color: "var(--text-secondary, #666)", marginBottom: 20 }}>
            Point your camera at any food to get an instant verdict.
          </p>
          <button onClick={handleOpenCamera}
            style={{ padding: "12px 32px", borderRadius: 10, border: "none",
                     background: "#1a1a1a", color: "#fff", fontSize: 15,
                     cursor: "pointer", width: "100%" }}>
            Open camera
          </button>
        </div>
      )}

      {/* Camera viewfinder */}
      {phase === "camera" && (
        <div>
          {error && (
            <p style={{ color: "var(--text-danger, #c00)", fontSize: 13, marginBottom: 10 }}>
              {error}
            </p>
          )}
          <video ref={videoRef} autoPlay playsInline muted
            style={{ width: "100%", borderRadius: 12, background: "#000",
                     display: "block", maxHeight: 320, objectFit: "cover" }} />
          <button onClick={handleScan}
            style={{ marginTop: 12, width: "100%", padding: "14px 0", borderRadius: 10,
                     border: "none", background: "#1a1a1a", color: "#fff",
                     fontSize: 16, fontWeight: 500, cursor: "pointer" }}>
            Scan food
          </button>
          <button onClick={handleRescan}
            style={{ marginTop: 8, width: "100%", padding: "10px 0", borderRadius: 10,
                     border: "1px solid #ddd", background: "transparent",
                     fontSize: 14, cursor: "pointer" }}>
            Cancel
          </button>
        </div>
      )}

      {/* Loading */}
      {phase === "loading" && <LoadingState photo={photo} />}

      {/* Result */}
      {phase === "result" && result && (
        <div>
          <img src={photo} alt="scanned food"
            style={{ width: "100%", borderRadius: 12, maxHeight: 220,
                     objectFit: "cover", display: "block" }} />
          <VerdictCard result={result} onRescan={handleRescan} />
          {isSupported && (
            <button onClick={() => speak(buildSpeech(result))}
              style={{ marginTop: 8, width: "100%", padding: "9px 0", borderRadius: 8,
                       border: "1px solid #ddd", background: "transparent",
                       fontSize: 13, cursor: "pointer", color: "var(--text-secondary, #666)" }}>
              Read aloud again
            </button>
          )}
        </div>
      )}

      {/* Error */}
      {phase === "error" && (
        <div style={{ textAlign: "center", padding: "1.5rem 0" }}>
          <p style={{ color: "var(--text-danger, #c00)", fontSize: 14, marginBottom: 16 }}>
            Something went wrong: {apiError}
          </p>
          <button onClick={handleRescan}
            style={{ padding: "10px 24px", borderRadius: 8, border: "1px solid #ddd",
                     background: "transparent", fontSize: 14, cursor: "pointer" }}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
