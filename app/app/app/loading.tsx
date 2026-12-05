/**
 * Shown the instant a link inside /app is clicked, while the next page is
 * fetched on the server (PPK, 2026-12-05: "when i click it takes some time
 * to response. some time i need to click twice"). The app shell (sidebar,
 * top bar) stays; only the content area shows this, so the click visibly
 * registered and there is no reason to click again.
 */
export default function Loading(): React.ReactElement {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className="fixed left-0 right-0 top-0 z-[100] h-1 overflow-hidden bg-indigo/10">
        <div className="h-full w-1/3 animate-[ppkload_1.1s_ease-in-out_infinite] rounded-full bg-indigo" />
      </div>
      <style>{`@keyframes ppkload { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }`}</style>
      <div className="space-y-4 animate-pulse">
        <div className="h-8 w-56 rounded-md bg-cloud" />
        <div className="h-4 w-80 rounded bg-cloud/80" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-20 rounded-xl bg-cloud/70" />)}
        </div>
        <div className="h-64 rounded-xl bg-cloud/60" />
        <div className="text-xs text-ink-mute">Loading…</div>
      </div>
    </div>
  );
}
