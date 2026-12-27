// Loading geometry is abstract. Never draw invented candles or a fake progress percentage.
export function LoadingPulse({ label = "Loading market data" }: { label?: string }) {
  return (
    <span className="feed-loading" role="status">
      <span className="feed-bars" aria-hidden>
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      {label}
    </span>
  );
}

export function LoadingPanel() {
  return (
    <div className="panel feed-preview" role="status">
      <span className="sr-only">Loading section</span>
      <div aria-hidden>
        <i />
        <i />
      </div>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} aria-hidden>
          <i />
          <i />
          <i />
          <i />
        </div>
      ))}
    </div>
  );
}
