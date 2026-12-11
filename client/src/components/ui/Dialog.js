"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

const ConfirmContext = createContext(null);

/**
 * Replaces window.confirm with an in-app dialog built on <dialog>: the browser traps focus, handles Escape and
 * returns focus to the control that opened it. `confirm()` resolves true only when the user confirms.
 */
export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null);
  const dialog = useRef(null);

  const confirm = useCallback(options => new Promise(resolve => setRequest({ ...options, resolve })), []);

  useEffect(() => {
    if (request && !dialog.current?.open) dialog.current?.showModal();
  }, [request]);

  function settle(confirmed) {
    request?.resolve(confirmed);
    setRequest(null);
    if (dialog.current?.open) dialog.current.close();
  }

  const tone = request?.tone === "danger" ? "btn-danger" : "btn-primary";
  return <ConfirmContext value={confirm}>
    {children}
    <dialog ref={dialog} className="dialog" aria-labelledby="confirm-title" aria-describedby="confirm-body"
      onClose={() => { if (request) settle(false); }}>
      {request && <form method="dialog" onSubmit={event => { event.preventDefault(); settle(true); }}>
        <div className="dialog-body">
          <h2 id="confirm-title">{request.title}</h2>
          {request.body && <p id="confirm-body">{request.body}</p>}
        </div>
        <div className="dialog-actions">
          {/* Cancel takes focus first, so Enter on a destructive prompt never confirms by accident. */}
          <button type="button" className="btn btn-secondary" autoFocus onClick={() => settle(false)}>
            {request.cancelLabel ?? "Cancel"}</button>
          <button type="submit" className={`btn ${tone}`}>{request.confirmLabel ?? "Confirm"}</button>
        </div>
      </form>}
    </dialog>
  </ConfirmContext>;
}

/**
 * @returns {(options: { title: string, body?: string, confirmLabel?: string, cancelLabel?: string,
 *   tone?: "danger" }) => Promise<boolean>}
 */
export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm must be used inside ConfirmProvider");
  return confirm;
}
