export function LoadingSkeleton({ label }: { label: string }) {
  return (
    <div className="skeleton" role="status" aria-label={`Loading ${label}`}>
      <span className="skeleton-bar" />
      <span className="skeleton-bar" />
      <span className="skeleton-bar short" />
    </div>
  );
}
