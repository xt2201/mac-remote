import { useAppState } from "./state/AppContext";

export function App() {
  const { hostName } = useAppState();
  return (
    <main>
      <h1>{hostName}</h1>
    </main>
  );
}
