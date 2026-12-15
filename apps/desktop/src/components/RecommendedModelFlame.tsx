/** Compact animated flame marker shown beside relay-recommended StarAI models in picker dropdowns. */
export function RecommendedModelFlame({ label }: { label: string }) {
  return (
    <span
      className="starai-recommended-flame"
      role="img"
      aria-label={label}
      title={label}
    >
      <span className="starai-recommended-flame-spark spark-a" aria-hidden="true" />
      <span className="starai-recommended-flame-spark spark-b" aria-hidden="true" />
      <svg
        className="starai-recommended-flame-svg"
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          className="starai-recommended-flame-outer"
          d="M8.4 1.3c.3 2.1-.6 3.5-1.7 4.7-.9 1-1.7 2-1.7 3.4 0 .6.2 1.2.5 1.7-.9-.6-1.4-1.6-1.4-2.8 0-.4.1-.9.2-1.3C2.9 8.1 2 9.7 2 11.4 2 14 4.3 15.6 7.8 15.6c3.7 0 6.2-2.2 6.2-5.7 0-2.6-1.4-5.1-3.4-6.9-.4 1.1-1.1 1.9-1.9 2.2.6-1.3.5-2.7-.3-3.9Z"
        />
        <path
          className="starai-recommended-flame-core"
          d="M8.1 7.3c.2 1.2-.4 2-1 2.7-.5.5-.9 1.1-.9 1.9 0 1.2.9 2.1 2.1 2.1 1.4 0 2.4-1 2.4-2.5 0-1.5-.8-2.9-2.6-4.2Z"
        />
      </svg>
    </span>
  );
}
