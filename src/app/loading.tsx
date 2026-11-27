export default function Loading() {
  return (
    <div className="page-width content-page stack" aria-busy="true" aria-label="Loading">
      <div className="skeleton skeleton-title" />
      <div className="skeleton skeleton-line" />
      <div className="grid-2">
        <div className="card stack">
          <div className="skeleton skeleton-heading" />
          <div className="skeleton skeleton-line" />
        </div>
        <div className="card stack">
          <div className="skeleton skeleton-heading" />
          <div className="skeleton skeleton-line" />
        </div>
      </div>
    </div>
  );
}
