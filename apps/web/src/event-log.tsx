import type { Ref } from "react";

import type { EventLogPage } from "./app-ui.js";
import { formatCommittedEventText } from "./scene-art.js";

export interface EventLogProps {
  readonly page: EventLogPage;
  readonly onShowEarlier: () => void;
  readonly onShowNewer: () => void;
  readonly logRef?: Ref<HTMLOListElement>;
  readonly jumpRef?: Ref<HTMLButtonElement>;
  readonly pagingDisabled?: boolean;
}

export function EventLog({
  page,
  onShowEarlier,
  onShowNewer,
  logRef,
  jumpRef,
  pagingDisabled = false,
}: EventLogProps): React.JSX.Element {
  return (
    <div className="event-log-shell">
      {(page.showEarlier || page.showNewer) && (
        <div className="button-row" aria-label="事件紀錄分頁">
          {page.showEarlier && (
            <button type="button" onClick={onShowEarlier} disabled={pagingDisabled}>
              顯示較早的事件
            </button>
          )}
          {page.showNewer && (
            <button type="button" onClick={onShowNewer} disabled={pagingDisabled}>
              顯示較新的事件
            </button>
          )}
        </div>
      )}
      {/* Number the markers from the first row's seq so a later page does not restart at 1. */}
      <ol ref={logRef} className="event-log" start={page.rows[0]?.seq}>
        {page.rows.map((event) => (
          <li
            key={event.event_id}
            data-event-id={event.event_id}
            data-event-seq={event.seq}
          >
            <span className="event-seq">#{event.seq}</span>
            <span>{formatCommittedEventText(event)}</span>
            {event.type === "utterance" && typeof event.payload["text"] === "string" && (
              <blockquote className="speech-bubble" data-event-id={event.event_id}>
                {event.payload["text"]}
              </blockquote>
            )}
          </li>
        ))}
      </ol>
      <button
        ref={jumpRef}
        type="button"
        className="event-log-jump"
        hidden
        disabled={pagingDisabled}
      >跳到最新</button>
    </div>
  );
}
