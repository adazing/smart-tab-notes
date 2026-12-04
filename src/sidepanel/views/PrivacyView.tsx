export function PrivacyView({ onContinue, busy, error }: {
  onContinue: () => void; busy: boolean; error: string;
}): JSX.Element {
  return <section className="page">
    <h2 className="page__title">Your privacy controls</h2>
    <div className="card"><h3>What the extension reads</h3>
      <p>After you continue, selected text and nearby words are reported to the side panel when you select text on an allowed page. The highlight menu uses the text you select.</p>
      <p>Requesting page context reads the readable text from the current page.</p>
    </div>
    <div className="card"><h3>What is sent to AI</h3>
      <p>Highlight menu AI actions send your selection and current page context to the backend and may include content from eligible loaded tabs in the same window. Ask also sends your question. Chat uses the tabs you choose. Blocked sites are excluded.</p>
    </div>
    <div className="card"><h3>What stays local</h3>
      <p>Saved pages, notes, highlights, chat summaries and collections use local browser storage. Blocklist preferences also stay local. No synchronization is implemented. </p>
    </div>
    <div className="card"><h3>You decide</h3>
      <p>Settings lets you block websites and their subdomains from reading and tab context, clear the current page’s notes, or permanently clear saved extension data. The starter blocklist is not exhaustive.</p>
    </div>
    {error && <p role="alert" className="notice">{error}</p>}
    <button className="button" disabled={busy} onClick={onContinue}>{busy ? 'Saving…' : 'Continue'}</button>
  </section>;
}
