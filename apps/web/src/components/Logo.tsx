/**
 * Orbit's mark: one orbit round a centre, with a single moon on it, in plain ink lines. It has a file of its own so
 * the landing page, setup and log in (which load before the app does) can draw it without the app's shell.
 */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      aria-hidden
      className="shrink-0 text-ink"
      data-testid="logo"
    >
      <ellipse
        cx="16"
        cy="16"
        rx="13"
        ry="6.2"
        transform="rotate(-25 16 16)"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <circle cx="16" cy="16" r="3.6" fill="currentColor" />
      <circle cx="23.4" cy="8.3" r="2.5" fill="currentColor" />
    </svg>
  );
}
