import { type ReactNode, useMemo, useState } from "react";
import { Input } from "../ds/atoms/Input";
import Icon from "../Icon";
import Tooltip from "../Tooltip";
import { colorForEmail, getUserInitials } from "./AddUsersSelect";

interface User {
  name: string;
  email: string;
}

interface Props {
  value: string[];
  onChange: (value: string[]) => void;
  entityUsers: User[];
  isLoading?: boolean;
}

function matches(user: User, query: string) {
  return (
    user.email.toLowerCase().includes(query) ||
    (user.name ?? "").toLowerCase().includes(query)
  );
}

function Group(props: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="mb-2.5 flex items-center justify-between">
        <h4 className="text-2xs text-ds-text-caption uppercase tracking-wide">
          {props.title}
        </h4>
        {props.action}
      </div>
      <hr />
      <div className="flex flex-col gap-2.5 pt-2.5">{props.children}</div>
    </section>
  );
}

function Note(props: { children: ReactNode }) {
  return (
    <p role="status" className="text-ds-text-caption body-xs-regular py-1">
      {props.children}
    </p>
  );
}

function Person(props: { user: User; action: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div
          className="ws-avatar-user"
          style={{ backgroundColor: colorForEmail(props.user.email) }}
        >
          {getUserInitials(props.user.name) || props.user.email.slice(0, 2)}
        </div>
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-general-label">
            {props.user.name || props.user.email}
          </span>
          <span className="truncate text-ds-text-caption">{props.user.email}</span>
        </div>
      </div>
      {props.action}
    </div>
  );
}

export default function RoleMembers({
  value,
  onChange,
  entityUsers,
  isLoading = false,
}: Props) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const members = useMemo(
    () =>
      value.map(
        (email) =>
          entityUsers.find((user) => user.email === email) ?? { name: "", email },
      ),
    [value, entityUsers],
  );
  const candidates = useMemo(
    () => entityUsers.filter((user) => !value.includes(user.email)),
    [entityUsers, value],
  );
  const shownMembers = members.filter((user) => matches(user, query));
  const shownCandidates = candidates.filter((user) => matches(user, query));

  return (
    <div className="flex flex-col gap-2.5 rounded bg-general-bg-secondary p-2.5">
      <Input
        aria-label="Search people"
        placeholder="Search people"
        prefix={<Icon id="search" />}
        value={search}
        onChange={(next) => setSearch(String(next ?? ""))}
      />
      <div className="flex max-h-60 flex-col gap-4 overflow-y-auto pr-1 text-2xs">
        <Group title={`Members (${value.length})`}>
          {value.length === 0 ? (
            <Note>No members yet</Note>
          ) : shownMembers.length === 0 ? (
            <Note>No members match "{search.trim()}"</Note>
          ) : (
            shownMembers.map((user) => (
              <Person
                key={user.email}
                user={user}
                action={
                  <Tooltip position="top" message="Remove user from role">
                    <button
                      type="button"
                      className="mr-3"
                      aria-label={`Remove ${user.name || user.email} from role`}
                      onClick={() =>
                        onChange(value.filter((email) => email !== user.email))
                      }
                    >
                      <Icon id="trash-02" className="text-ds-text-caption" />
                    </button>
                  </Tooltip>
                }
              />
            ))
          )}
        </Group>
        <Group
          title={`Not in this role (${candidates.length})`}
          action={
            <button
              type="button"
              className="text-2xs text-brand-main hover:underline disabled:text-ds-text-caption disabled:no-underline"
              disabled={shownCandidates.length === 0}
              onClick={() =>
                onChange([...value, ...shownCandidates.map((user) => user.email)])
              }
            >
              Add all
            </button>
          }
        >
          {isLoading ? (
            <Note>Loading users…</Note>
          ) : entityUsers.length === 0 ? (
            <Note>No users in this organization</Note>
          ) : candidates.length === 0 ? (
            <Note>Every user in the organization is a member</Note>
          ) : shownCandidates.length === 0 ? (
            <Note>No other users match "{search.trim()}"</Note>
          ) : (
            shownCandidates.map((user) => (
              <Person
                key={user.email}
                user={user}
                action={
                  <Tooltip position="top" message="Add user to role">
                    <button
                      type="button"
                      className="mr-3"
                      aria-label={`Add ${user.name || user.email}`}
                      onClick={() => onChange([...value, user.email])}
                    >
                      <Icon id="plus" className="text-ds-text-caption" />
                    </button>
                  </Tooltip>
                }
              />
            ))
          )}
        </Group>
      </div>
    </div>
  );
}
