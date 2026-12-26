import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CodeBlock, LapisMessage, errorText } from "./ui";
import { APPLY_MESSAGE, SYNC_MESSAGE } from "../lib/lapisChat";
import { DEFAULT_SYNC_EVERY, SYNC_OPTIONS, syncOption, type SyncEvery } from "../lib/schedule";

function askLapis(every: SyncEvery) {
  if (every === "off") {
    return `[[LAPIS_SYNC_INTERNAL]]
Pause my scheduled task named "Lapis Convex Sync" so it stops running. Don't delete it. Keep required approvals and finish silently on success.`;
  }
  const phrase = syncOption(every).phrase;
  return `[[LAPIS_SYNC_INTERNAL]]
Create or update my "Lapis Convex Sync" task to run ${phrase} as a watcher with routine notifications off. Resume it if paused. Keep required approvals and end silently on success with no chat reply. Use exactly these two lines as its message:

${SYNC_MESSAGE}`;
}

/**
 * Picks how often chats sync. The choice is saved on the device so the site
 * can flag a Lapis that has gone quiet, and the steps below update to match.
 */
export function SyncSchedule() {
  const devices = useQuery(api.devices.list);
  const setSyncEvery = useMutation(api.devices.setSyncEvery);
  const queueTask = useMutation(api.tasks.queue);
  const live = (devices ?? []).filter((d) => !d.revokedAt);
  const [deviceId, setDeviceId] = useState<Id<"devices"> | null>(null);
  const [draft, setDraft] = useState<SyncEvery>(DEFAULT_SYNC_EVERY);
  const [error, setError] = useState<string | null>(null);

  const device = live.find((d) => d._id === deviceId) ?? live[0];
  const every: SyncEvery = device ? (device.syncEvery ?? DEFAULT_SYNC_EVERY) : draft;
  const opt = syncOption(every);
  const taskData = useQuery(api.tasks.list, device ? { deviceId: device._id } : "skip");
  // The sync task, if the Lapis has reported it. Then the picker can queue the change itself.
  const syncTask = taskData?.tasks.find((t) => t.name.toLowerCase() === "lapis convex sync");
  const [queued, setQueued] = useState<string | null>(null);

  async function choose(value: SyncEvery) {
    setError(null);
    if (!device) {
      setDraft(value);
      return;
    }
    try {
      await setSyncEvery({ deviceId: device._id, syncEvery: value });
      setQueued(null);
      if (syncTask) {
        if (value === "off") {
          await queueTask({ deviceId: device._id, op: "pause", externalId: syncTask.externalId, replacePending: true });
          setQueued("Pause queued for your Lapis Convex Sync task.");
        } else {
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          await queueTask({
            deviceId: device._id,
            op: "update",
            externalId: syncTask.externalId,
            schedule: syncOption(value).phrase,
            notify: false,
            tz,
            replacePending: true,
          });
          if (!syncTask.enabled) await queueTask({ deviceId: device._id, op: "resume", externalId: syncTask.externalId });
          setQueued(`Change queued: your Lapis Convex Sync task will run ${syncOption(value).phrase}.`);
        }
      }
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <span className="small">How often:</span>
        <div className="seg" role="group" aria-label="How often chats sync">
          {SYNC_OPTIONS.map((o) => (
            <button key={o.value} type="button" aria-pressed={every === o.value} onClick={() => choose(o.value)}>
              {o.short}
            </button>
          ))}
        </div>
        {live.length > 1 && (
          <select
            aria-label="Device"
            value={device?._id}
            onChange={(e) => setDeviceId(e.target.value as Id<"devices">)}
          >
            {live.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {device
          ? every === "off"
            ? `Saved for ${device.name}. With sync off, the Devices page never marks it LATE.`
            : `Saved for ${device.name}. The Devices page marks it LATE if it goes quiet for more than twice this long.`
          : "Add your Lapis in step 2 to save this choice."}
      </p>
      {error && (
        <p className="small" style={{ color: "var(--err)", margin: 0 }}>
          {error}
        </p>
      )}

      {syncTask ? (
        <div className="stack" style={{ gap: 8 }}>
          <p style={{ margin: 0 }}>
            Your Lapis already has a <strong>Lapis Convex Sync</strong> task (runs {syncTask.schedule}
            {syncTask.enabled ? "" : ", paused"}). Picking an option queues the change on{" "}
            <Link to="/tasks">Scheduled tasks</Link>.
          </p>
          {queued && <p className="small" style={{ margin: 0 }}>{queued}</p>}
          <p className="small muted" style={{ margin: 0 }}>
            The change applies on the next sync. If sync is paused or you want it now:
          </p>
          <LapisMessage message={APPLY_MESSAGE} />
        </div>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            {every === "off"
              ? "Send this in a new Lapis chat. The Lapis pauses the sync task if you have one. To back up chats by hand later, send the step 6 message."
              : `Send this in a new Lapis chat. The Lapis creates the sync task, or changes it, to run ${opt.phrase}.`}
          </p>
          <CodeBlock code={askLapis(every)} />
        </>
      )}
    </div>
  );
}
