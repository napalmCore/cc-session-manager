import { useId, useRef, useState } from "react";
import {
  Button,
  Dialog,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";
import { postJson } from "./api.js";
import cssClasses from "./App.module.css";
import { forgetPageKey } from "./pageKey.js";

const styles = cssClasses as Record<
  | "button"
  | "dangerButton"
  | "dialog"
  | "dialogButtons"
  | "dialogTitle"
  | "modal"
  | "notifyButton"
  | "overlay",
  string
>;

/**
 * Sign out everywhere (FR-48): every browser and installed app needs a new sign-in link. Cancel
 * has focus, so Enter alone never confirms.
 */
export function SignOut({
  isDisabled,
  announce,
}: {
  isDisabled: boolean;
  announce: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const describedBy = useId();

  const signOut = async () => {
    setBusy(true);
    const reply = await postJson("/api/sign-out");
    setBusy(false);
    // A 401 means this page was already signed out, so it does what a sign-out would.
    if (reply?.status !== 200 && reply?.status !== 401) {
      setOpen(false);
      announce("Couldn't sign out. Try again.");
      return;
    }
    forgetPageKey();
    // The cookie is gone, so the reload shows the server's "Not signed in" page.
    window.location.reload();
  };

  return (
    <>
      <Button
        ref={opener}
        className={styles.notifyButton}
        isDisabled={isDisabled}
        onPress={() => {
          setOpen(true);
        }}
      >
        Sign out everywhere…
      </Button>
      <ModalOverlay
        className={styles.overlay}
        isOpen={open}
        onOpenChange={(next) => {
          if (!next && !busy) setOpen(false);
        }}
      >
        <Modal className={styles.modal}>
          <Dialog
            role="alertdialog"
            className={styles.dialog}
            aria-describedby={describedBy}
          >
            <Heading slot="title" className={styles.dialogTitle}>
              Sign out everywhere?
            </Heading>
            <div id={describedBy}>
              <p>
                Every browser tab and installed app showing this dashboard will
                be signed out.
              </p>
              <p>
                To sign in again, run cc-session-manager in a terminal and open
                the link it gives you.
              </p>
            </div>
            <div className={styles.dialogButtons}>
              <Button
                autoFocus
                className={styles.button}
                isDisabled={busy}
                onPress={() => {
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                className={`${styles.button} ${styles.dangerButton}`}
                isDisabled={busy}
                onPress={() => {
                  void signOut();
                }}
              >
                Sign out everywhere
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
