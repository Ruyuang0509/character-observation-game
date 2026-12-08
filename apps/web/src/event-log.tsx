import type { Ref } from "react";

import { ambientLineText } from "./ambient-lines.js";
import { textOnlyPlaybackEntries, type EventLogPage } from "./app-ui.js";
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
        {page.rows.map((event) => {
          const ambientText = ambientLineText(event);
          return (
            <li
              key={event.event_id}
              data-event-id={event.event_id}
              data-event-seq={event.seq}
            >
              <span className="event-seq">#{event.seq}</span>
              <span>{formatCommittedEventText(event)}</span>
              {ambientText !== null && (
                <span className="event-ambient-line">{ambientText}</span>
              )}
              {event.type === "utterance" && typeof event.payload["text"] === "string" && (
                <blockquote className="speech-bubble" data-event-id={event.event_id}>
                  {event.payload["text"]}
                </blockquote>
              )}
            </li>
          );
        })}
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

export interface TextOnlyEventLogProps {
  readonly page: Pick<EventLogPage, "rows" | "showEarlier" | "showNewer">;
  readonly onShowEarlier: () => void;
  readonly onShowNewer: () => void;
}

export function TextOnlyEventLog({
  page,
  onShowEarlier,
  onShowNewer,
}: TextOnlyEventLogProps): React.JSX.Element {
  const entries = textOnlyPlaybackEntries(page.rows);
  return (
    <div className="event-log-shell">
      {(page.showEarlier || page.showNewer) && (
        <div className="button-row" aria-label="原檔事件純文字播放分頁">
          {page.showEarlier && (
            <button type="button" onClick={onShowEarlier}>顯示較早的事件</button>
          )}
          {page.showNewer && (
            <button type="button" onClick={onShowNewer}>顯示較新的事件</button>
          )}
        </div>
      )}
      <ol
        className="event-log"
        start={entries[0]?.seq}
        aria-label="原檔事件純文字播放"
      >
        {entries.map((event, index) => (
          <li
            key={`${event.eventId}-${event.seq}-${index}`}
            value={event.seq}
            data-event-id={event.eventId}
            data-event-seq={event.seq}
          >
            <span className="event-seq">#{event.seq}</span>
            <span>{event.text}</span>
            {event.ambientText !== null && (
              <span className="event-ambient-line">{event.ambientText}</span>
            )}
            {event.utterance !== null && (
              <blockquote className="speech-bubble" data-event-id={event.eventId}>
                {event.utterance}
              </blockquote>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
