import { ImageResponse } from "next/og";

export const alt = "Continuum - the security layer for the autonomous agent economy";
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
          alignItems: "center",
          background: "#0b1526",
          padding: "0 96px",
        }}
      >
        <svg width="220" height="220" viewBox="0 0 64 64">
          <rect width="64" height="64" rx="14" fill="#101f39" />
          <path
            d="M32 12l16 6v14c0 10.5-6.5 17.5-16 20.5-9.5-3-16-10-16-20.5V18l16-6z"
            fill="none"
            stroke="#0f6bf2"
            strokeWidth="4"
            strokeLinejoin="round"
          />
          <path
            d="M25 31.5l5 5 9-10"
            fill="none"
            stroke="#ffffff"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <div style={{ display: "flex", flexDirection: "column", marginLeft: 64 }}>
          <div style={{ fontSize: 88, fontWeight: 700, color: "#ffffff", letterSpacing: -2 }}>
            Continuum
          </div>
          <div style={{ fontSize: 38, color: "#8fa3bf", marginTop: 16 }}>
            The security layer for the autonomous agent economy
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
