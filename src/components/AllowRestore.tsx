import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { formatClock } from "../lib/format";
import { useNow } from "../lib/useNow";
import type { Device } from "./DeviceSettings";
import { ErrorBanner, Skeleton } from "./ui";

/** Opens or closes restores for one device. The server closes them by itself after an hour. Devices shows the end time under Status instead. */
export function RestoreSwitch({ device, note = true }: { device: Device; note?: boolean }) {
  const now = useNow(10_000);
  const allow = useMutation(api.devices.allowRestore);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const open = (device.restoreUntil ?? 0) > now;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await allow({ deviceId: device._id, on: !open });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn sm"
        aria-label={`${open ? "Stop restore" : "Allow restore"} for ${device.name}`}
        data-tip={open ? "Go back to upload only now." : "Let this device read the backup for one hour."}
        onClick={toggle}
        disabled={busy}
      >
        {open ? "Stop restore" : "Allow restore"}
      </button>
      {open && note && <span className="small" role="status">Restores open until {formatClock(device.restoreUntil!)}</span>}
      {error != null && <ErrorBanner error={error} />}
    </>
  );
}

/** The same switch for each connected device, for pages that explain how to restore. */
export function AllowRestore() {
  const devices = useQuery(api.devices.list)?.filter((d) => !d.revokedAt);
  if (!devices) return <Skeleton lines={1} />;
  if (devices.length === 0) {
    return (
      <Link className="btn sm" to="/devices">
        Connect a device
      </Link>
    );
  }
  return (
    <div className="stack" style={{ gap: 8 }}>
      {devices.map((d) => (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }} key={d._id}>
          {devices.length > 1 && <strong>{d.name}</strong>}
          <RestoreSwitch device={d} />
        </div>
      ))}
    </div>
  );
}
