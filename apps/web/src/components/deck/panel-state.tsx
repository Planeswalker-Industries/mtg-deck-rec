import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function PanelError({ message }: { message: string }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Couldn&apos;t load these cards</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
