export default function Logo({ variant = "sidebar" }) {
  return (
    <div className={`mtmct-logo mtmct-logo-${variant}`}>
      <svg
        aria-label="Logo MTMCT"
        className="mtmct-emblem"
        role="img"
        viewBox="0 0 220 220"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle cx="110" cy="110" r="105" fill="#0B192C" />
        <circle cx="110" cy="110" r="100" fill="#D4AF37" />
        <circle cx="110" cy="110" r="94" fill="#8B1E24" stroke="#0B192C" strokeWidth="3" />
        <circle cx="110" cy="110" r="82" fill="none" stroke="#E8CD78" strokeWidth="1.5" />
        <path d="m110 20 5.2 10.6 11.7 1.7-8.5 8.3 2 11.7-10.4-5.5-10.4 5.5 2-11.7-8.5-8.3 11.7-1.7z" fill="#D4AF37" stroke="#F5E5A8" strokeWidth="1.5" />
        <g fill="#D4AF37" stroke="#F1DB8B" strokeWidth="1">
          <path d="M61 164c-17-12-27-31-27-52" fill="none" strokeWidth="2" />
          <ellipse cx="43" cy="127" rx="5" ry="10" transform="rotate(-44 43 127)" />
          <ellipse cx="39" cy="112" rx="5" ry="10" transform="rotate(-22 39 112)" />
          <ellipse cx="41" cy="97" rx="5" ry="10" transform="rotate(5 41 97)" />
          <ellipse cx="47" cy="83" rx="5" ry="10" transform="rotate(28 47 83)" />
          <ellipse cx="55" cy="72" rx="5" ry="10" transform="rotate(48 55 72)" />
          <path d="M159 164c17-12 27-31 27-52" fill="none" strokeWidth="2" />
          <ellipse cx="177" cy="127" rx="5" ry="10" transform="rotate(44 177 127)" />
          <ellipse cx="181" cy="112" rx="5" ry="10" transform="rotate(22 181 112)" />
          <ellipse cx="179" cy="97" rx="5" ry="10" transform="rotate(-5 179 97)" />
          <ellipse cx="173" cy="83" rx="5" ry="10" transform="rotate(-28 173 83)" />
          <ellipse cx="165" cy="72" rx="5" ry="10" transform="rotate(-48 165 72)" />
        </g>
        <g fill="none" stroke="#E8CD78" strokeLinecap="round">
          <path d="M73 105a37 37 0 0 1 74 0" strokeWidth="2" />
          <path d="M82 105a28 28 0 0 1 56 0" strokeWidth="1.5" />
          <path d="M92 105a18 18 0 0 1 36 0" strokeWidth="1.5" />
          <path d="M110 72v8m-33 25h8m50 0h8" strokeWidth="2" />
        </g>
        <circle cx="110" cy="105" r="15" fill="#0B192C" stroke="#D4AF37" strokeWidth="3" />
        <circle cx="110" cy="105" r="7" fill="#8FB9CE" stroke="#FFF0BD" strokeWidth="1.5" />
        <circle cx="113" cy="102" r="2" fill="#fff" opacity=".85" />
        <path d="M76 145h9l7-13h36l9 13h7c4 0 7 3 7 7v8H76v-8c0-4 0-7 0-7Z" fill="#D4AF37" stroke="#F5E5A8" strokeLinejoin="round" strokeWidth="2" />
        <path d="m96 135-5 10h39l-6-10z" fill="#31556A" stroke="#F5E5A8" strokeWidth="1" />
        <circle cx="91" cy="160" r="6" fill="#0B192C" stroke="#D4AF37" strokeWidth="2" />
        <circle cx="139" cy="160" r="6" fill="#0B192C" stroke="#D4AF37" strokeWidth="2" />
        <defs>
          <path d="M38 116a72 72 0 0 0 144 0" id="mtmct-badge-inscription" />
        </defs>
        <text fill="#FFE5A0" fontFamily="Arial, sans-serif" fontSize="6" fontWeight="700" letterSpacing=".8">
          <textPath href="#mtmct-badge-inscription" startOffset="50%" textAnchor="middle">MTMCT • HỆ THỐNG TRUY VẾT PHƯƠNG TIỆN</textPath>
        </text>
      </svg>
      <span className="mtmct-wordmark">
        <strong>MTMCT</strong>
        <span>HỆ THỐNG TRUY VẾT PHƯƠNG TIỆN ĐA CAMERA</span>
      </span>
    </div>
  );
}
