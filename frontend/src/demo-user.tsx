import { createContext, useContext, useState, type ReactNode } from "react";

export interface DemoUser {
  /** Sent as `X-User-Id`. */
  id: string;
  name: string;
}

const demoUsers: [DemoUser, ...DemoUser[]] = [
  { id: "7a1f0c52-0d3b-4a86-9c1e-5b2d8e4f6a01", name: "Alice" },
  { id: "7a1f0c52-0d3b-4a86-9c1e-5b2d8e4f6a02", name: "Bob" },
  { id: "7a1f0c52-0d3b-4a86-9c1e-5b2d8e4f6a03", name: "Carol" },
  { id: "7a1f0c52-0d3b-4a86-9c1e-5b2d8e4f6a04", name: "Dave" },
];

// Session storage belongs to one tab, so two tabs can be two users.
const STORAGE_KEY = "demo-user";

const findUser = (id: string | null) => demoUsers.find((user) => user.id === id);

const DemoUserContext = createContext<{
  user: DemoUser;
  choose: (id: string) => void;
} | null>(null);

export function DemoUserProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState(
    () => findUser(sessionStorage.getItem(STORAGE_KEY)) ?? demoUsers[0],
  );
  const choose = (id: string) => {
    const chosen = findUser(id);
    if (!chosen) return;
    sessionStorage.setItem(STORAGE_KEY, id);
    setUser(chosen);
  };
  return <DemoUserContext value={{ user, choose }}>{children}</DemoUserContext>;
}

function useDemoUserContext() {
  const context = useContext(DemoUserContext);
  if (!context) throw new Error("DemoUserProvider is missing");
  return context;
}

export const useDemoUser = () => useDemoUserContext().user;

export function DemoUserSwitcher() {
  const { user, choose } = useDemoUserContext();
  return (
    <label>
      Demo user{" "}
      <select value={user.id} onChange={({ target }) => choose(target.value)}>
        {demoUsers.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
