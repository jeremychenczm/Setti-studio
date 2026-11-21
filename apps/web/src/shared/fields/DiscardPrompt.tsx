import { Button } from "../ui";

/** A dialog footer asking before something only the form holds is thrown away (drawn by us: the browser's confirm box speaks its own language). */
export const DiscardPrompt = ({ message, onKeep, onDiscard }: { message: string; onKeep: () => void; onDiscard: () => void }) => (
  <>
    <p role="alert" className="mr-auto self-center text-[13px]">{message}</p>
    <Button onClick={onKeep}>Keep editing</Button>
    <Button variant="danger" onClick={onDiscard}>Discard</Button>
  </>
);
