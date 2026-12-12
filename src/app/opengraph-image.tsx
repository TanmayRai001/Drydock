import { ImageResponse } from "next/og";

export const alt = "Shipcheck: a security check for AI-written JavaScript and TypeScript";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "#0a0b0a",
          backgroundImage:
            "linear-gradient(to right, rgba(237,238,233,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(237,238,233,0.05) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          color: "#edeee9",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 10,
              border: "2px solid rgba(237,238,233,0.32)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
              <path d="M5 12.4 9.6 17 19 6.5" stroke="#c8f169" strokeWidth="3" />
            </svg>
          </div>
          <div style={{ fontSize: 34, fontWeight: 600, letterSpacing: -1 }}>Shipcheck</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
          <div style={{ fontSize: 76, fontWeight: 600, lineHeight: 1.04, letterSpacing: -3, maxWidth: 960 }}>
            A security check for the code your AI wrote and you skimmed.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 28, color: "#b6bab3" }}>
            <div style={{ width: 14, height: 14, background: "#c8f169", borderRadius: 3 }} />
            Reads your last 20 commits for keys you deleted but never rotated.
          </div>
        </div>
      </div>
    ),
    size,
  );
}
