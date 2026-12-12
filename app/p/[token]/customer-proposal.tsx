"use client";

import { useEffect, useRef, useState } from "react";
import ProposalDocument, { type ProposalOption } from "../../../components/proposals/ProposalDocument";
import { chosenKey, chosenMessage } from "../../../lib/proposals/chosen";
import type { ProposalDoc } from "../../../lib/proposals/document";
import { doNotTrack, eventsUrl, sendViewerEvent, startHeartbeat } from "../../../lib/proposals/viewer-events";
import styles from "./customer-page.module.css";

/** Customer proposal with viewer events: opened (once per load), viewed heartbeats (not under Do Not Track),
    option_chosen on tapping an option card or, on phones, "Choose this option" in the sticky bottom bar.
    Choosing only tells Mason; staff confirm the Accept, never the customer.
    After a choice (founder, field test 13 Dec): a confirmation names the option and price, the chosen button turns
    into a done state ("✓ Chosen", not tappable), the other says "Switch to this option", and tapping the current
    choice again sends nothing. The choice is remembered on this device (localStorage, per link). */

const isOption = (value: unknown): value is ProposalOption => value === "essential" || value === "addon";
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

  // The choice made earlier on this device (no event: Mason already has it).
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(chosenKey(token));
      if (isOption(saved) && (saved === "essential" || doc.addonPrice !== null)) setChosen(saved);
    } catch {
      // Private mode or storage off: the choice is just not remembered.
    }
  }, [token, doc.addonPrice]);

  const choose = (option: ProposalOption) => {
    if (option === chosen) return; // the current choice again: nothing new to tell Mason
    setChosen(option);
    try {
      window.localStorage.setItem(chosenKey(token), option);
    } catch {
      // Not remembered on this device; the event below still tells Mason.
    }
    sendViewerEvent(url, { type: "option_chosen", option });
  };

  const options = [
    { option: "essential" as const, label: doc.copy.optionsPage.essentialTitle, price: doc.essentialPrice },
    ...(doc.addonPrice !== null ? [{ option: "addon" as const, label: doc.copy.optionsPage.addonTitle, price: doc.addonPrice }] : [])
  ];

  const picked = options.find((entry) => entry.option === chosen) ?? null;
  const message = picked ? chosenMessage(picked.label, picked.price) : "";

  return (
    <main className={styles.main}>
      <ProposalDocument doc={doc} chosen={chosen} onChoose={choose} />
      {/* Wider screens (the option cards are the buttons there): the same confirmation under the document. */}
      <p className={styles.chosenPanel} role="status" aria-live="polite" data-testid="chosen-confirmation">
        {message}
      </p>
      {/* Phones (≤ 430 px): both prices always in reach, one button per option. */}
      <div className={styles.chooseBar} data-testid="choose-bar" role="region" aria-label="Choose an option">
        <p className={styles.chooseThanks} role="status" aria-live="polite" data-testid="choose-thanks">
          {message}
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
                aria-label={chosen === option ? `Chosen: ${label}, ${price}` : `${chosen ? "Switch to" : "Choose"} ${label}, ${price}`}
                data-testid={`choose-${option}`}
                aria-disabled={chosen === option ? true : undefined}
                onClick={() => choose(option)}
              >
                {chosen === option ? "✓ Chosen" : chosen ? "Switch to this option" : "Choose this option"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
