import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { t } from "@/lib/i18n";

/**
 * The "Shared with me" heading, with the one control it carries: re-read the
 * session so a share granted while the reader sat here appears.
 *
 * Files and Contacts offer the same section, and the button is the same
 * question on both, so it is asked once here. The spinner clears even when the
 * refresh fails -- a failed read leaves the stores with what the last session
 * said, and must not leave the control looking busy forever.
 */
export function SharesSection({
  onRefresh,
}: {
  onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  return (
    <div className="nav-section">
      <span>{t("Shared with me")}</span>
      <button
        className="icon-btn sm"
        title={t("Check for new shares")}
        aria-label={t("Check for new shares")}
        onClick={async () => {
          setRefreshing(true);
          try {
            await onRefresh();
          } finally {
            setRefreshing(false);
          }
        }}
      >
        <RefreshCw size={14} className={refreshing ? "spin" : ""} />
      </button>
    </div>
  );
}
