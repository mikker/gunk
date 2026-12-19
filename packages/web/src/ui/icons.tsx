// A handful of stroke icons (24px grid, currentColor). Inline SVG, no icon font.

import type { JSX } from "preact";

const paths: Record<string, JSX.Element> = {
  pin: <path d="M12 15v6M8 3h8l-1 7 4 4v1H5v-1l4-4z" />,
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </>
  ),
  pencil: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  plus: <path d="M12 5v14M5 12h14" />,
  back: <path d="M15 18l-6-6 6-6" />,
  chevron: <path d="M6 9l6 6 6-6" />,
  files: <path d="M4 5a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />,
  history: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 3" />
    </>
  ),
  share: <path d="M12 3v12M7 8l5-5 5 5M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="7" />
      <path d="M20 20l-4.55-4.55" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  upload: <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />,
  hourglass: <path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  sliders: <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4" />,
  logout: <path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h10" />,
  rotate: <path d="M20 12a8 8 0 1 1-2.3-5.7L20 8M20 3v5h-5" />,
  doc: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" />,
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M14 4v16" />
    </>
  ),
  crumb: <path d="M10 7l5 5-5 5" />,
  canvas: (
    <>
      <rect x="3" y="3" width="11" height="11" rx="2" />
      <circle cx="16.5" cy="16.5" r="4.5" />
    </>
  ),
  github: (
    <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  phone: (
    <>
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </>
  ),
  app: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M7 6.5h.01M10 6.5h.01" />
    </>
  ),
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

/** The app icon: the drip of lime gunk on a zinc tile (design/brand; `bun run icons` renders the rest). */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg class="logo" width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true">
      <rect width="1024" height="1024" rx="230" fill="#18181b" />
      <path
        fill="#d9f99d"
        transform="translate(196.6868 194.56) scale(0.6349)"
        d="M 720.2 0.7 C 722.3 0.4 724.6 0.6 726.7 0.4 C 847.9 -7 947.3 84.5 949 206.3 C 949.9 266.2 934.5 308.5 903.7 359.6 C 885.7 389.6 873.1 425.9 867.5 460.3 C 857.7 518.9 873.4 587.1 829 634.3 C 795.7 669.8 748.9 667.2 717.7 630.7 C 683.2 590.3 703.2 535.7 665.8 498.2 C 656.4 487.9 634.4 477.5 619.9 478.8 C 524.9 487.4 534.4 652.8 534.7 711.1 L 534.8 817.3 C 534.9 869.3 539.7 937.9 501.3 978.9 C 474.7 1007.1 426.4 1006.9 399.3 979 C 361.7 940.4 365.3 877.4 365.3 827.4 L 365.2 746.9 C 365.2 712.4 364.5 677.3 358.5 643.2 C 352.7 608.7 325.2 571.2 286.5 578.5 C 227.6 589.5 229.2 669.2 227 715.2 C 226.7 720.8 224.9 726.7 224.6 732.3 C 222 770.4 199.5 825.4 156.5 832.4 C 63.7 847.5 56.4 728.1 58 664.2 C 58.6 640.4 57.4 615.1 57.6 591.1 C 57.3 567.6 53.3 542.7 49.9 519.5 C 40.7 461.6 9.4 409.4 2.3 351.1 C -0.5 327.8 -1 293.4 2.3 270.2 C 17 165.6 92 76.1 188 35.4 C 212.1 24.9 237.3 17.4 263.2 13.1 C 328.2 1.7 390.6 9.6 452.2 33.9 C 470.8 41.3 496.6 49 516.7 50.9 C 567.6 55.8 613 30.8 659.4 14.3 C 679 7.3 699.6 3.9 720.2 0.7 z M 872.5 722.7 C 932.6 716.2 986.5 759.7 992.7 819.8 C 999 879.8 955.2 933.6 895.1 939.6 C 835.4 945.5 782.1 902.1 775.9 842.4 C 769.6 782.7 812.8 729.2 872.5 722.7 z"
      />
    </svg>
  );
}
