"use client";

import { useEffect, useRef, useState } from "react";
import ProposalDocument, { type ProposalOption } from "../../../components/proposals/ProposalDocument";
import type { ProposalDoc } from "../../../lib/proposals/document";
import { doNotTrack, eventsUrl, sendViewerEvent, startHeartbeat } from "../../../lib/proposals/viewer-events";
import styles from "./customer-page.module.css";

/** Customer proposal with viewer events: opened (once per load), viewed heartbeats (not under Do Not Track),
    option_chosen on tapping an option card or, on phones, "Choose this option" in the sticky bottom bar.
    Choosing only tells Mason; staff confirm the Accept, never the customer. */

export const CHOSEN_THANKS = "Thanks, we'll confirm with you";
export default function CustomerProposal({ doc, token, apiBase }: { doc: ProposalDoc; token: string; apiBase: string }) {
  const [chosen, setChosen] = useState<ProposalOption | null>(null);
  const url = eventsUrl(apiBase, token);
  const opened = useRef(false);

  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      sendViewerEvent(url, { type: "opened" });
    }
    if (doNotTrack({ navigator, window: window as unknown as { doNotTrack?: string } })) return;
    const heartbeat = startHeartbeat({
      send: (durationMs) => sendViewerEvent(url, { type: "viewed", durationMs }),
      isVisible: () => document.visibilityState === "visible",
      now: () => performance.now(),
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (handle) => window.clearInterval(handle as number)
    });
    const onVisibility = () => heartbeat.visibilityChanged();
    const onPageHide = () => heartbeat.pageHidden();
    const onPageShow = () => heartbeat.pageShown();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      heartbeat.stop();
    };
  }, [url]);

  const choose = (option: ProposalOption) => {
    setChosen(option);
    sendViewerEvent(url, { type: "option_chosen", option });
  };

  const options = [
    { option: "essential" as const, label: doc.copy.optionsPage.essentialTitle, price: doc.essentialPrice },
    ...(doc.addonPrice !== null ? [{ option: "addon" as const, label: doc.copy.optionsPage.addonTitle, price: doc.addonPrice }] : [])
  ];

  return (
    <main className={styles.main}>
      <ProposalDocument doc={doc} chosen={chosen} onChoose={choose} />
      {/* Phones (≤ 430 px): both prices always in reach, one button per option. */}
      <div className={styles.chooseBar} data-testid="choose-bar" role="region" aria-label="Choose an option">
        <p className={styles.chooseThanks} role="status" aria-live="polite" data-testid="choose-thanks">
          {chosen ? CHOSEN_THANKS : ""}
        </p>
        <div className={styles.chooseOptions} data-single={options.length === 1 ? "" : undefined}>
          {options.map(({ option, label, price }) => (
            <div key={option} className={styles.chooseOption} data-accent={option === "addon" ? "" : undefined}>
              <p className={styles.chooseLabel}>{label}</p>
              <p className={styles.choosePrice} data-testid={`choose-price-${option}`}>{price}</p>
              <button
                type="button"
                className={styles.chooseButton}
                aria-pressed={chosen === option}
                aria-label={`Choose ${label}, ${price}`}
                data-testid={`choose-${option}`}
                onClick={() => choose(option)}
              >
                {chosen === option ? "Chosen" : "Choose this option"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
