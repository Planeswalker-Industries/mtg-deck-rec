"use client";

import {
  BooleanInput,
  Datagrid,
  Button,
  DateField,
  Edit,
  EditButton,
  EmailField,
  FunctionField,
  List,
  NumberField,
  SaveButton,
  SearchInput,
  Show,
  SimpleForm,
  TabbedShowLayout,
  TextField,
  TextInput,
  Toolbar,
  TopToolbar,
  useRecordContext,
} from "react-admin";
import { Link as RouterLink } from "react-router-dom";
import { ScrollText } from "lucide-react";
import { MAX_ADMIN_NOTE_CHARS, MAX_DISPLAY_NAME_CHARS, type AdminUser } from "@/lib/admin/types";
import { Pill, Pills } from "./pill";
import { UserCollection } from "./user-collection";
import { UserDangerZone } from "./user-delete";
import { UserDecks } from "./user-decks";
import { COMPACT_DATE, COMPACT_DATE_TIME, tabular } from "./format";

/**
 * User management. The list is the whole account table; the editor exposes exactly the three things an admin can
 * change — the display name, platform admin access, and whether the account is banned. Everything else about an
 * account belongs to its owner.
 */

const userFilters = [<SearchInput key="q" source="q" alwaysOn placeholder="Email, name or id" />];
/** The full list's filters: the search, and only accounts whose ban is still in force. */
const userListFilters = [...userFilters, <BooleanInput key="bannedOnly" source="bannedOnly" label="Banned only" alwaysOn />];

const UserTitle = () => {
  const record = useRecordContext<AdminUser>();
  return <span>{record?.email ?? record?.displayName ?? "User"}</span>;
};

/**
 * One Status column rather than an Admin column and a Banned column, because both are false for almost every row and
 * two columns of crosses is 50 rows of noise to carry two facts.
 */
const StatusPills = () => {
  const record = useRecordContext<AdminUser>();
  if (!record) return null;
  return (
    <Pills emptyLabel="No flags">
      {[
        record.isAdmin && (
          <Pill key="admin" tone="ink">
            Admin
          </Pill>
        ),
        record.banned && (
          <Pill key="banned" tone="cut">
            Banned
          </Pill>
        ),
      ]}
    </Pills>
  );
};

export const UserList = () => (
  <List filters={userListFilters} sort={{ field: "createdAt", order: "DESC" }} perPage={25} actions={<TopToolbar />} empty={false}>
    <Datagrid rowClick="show" bulkActionButtons={false}>
      {/* Plain text, not an EmailField: the whole row opens the record, and a mailto link inside it is a second
          target competing for the same click. The address is a mail link on the Show screen, where it is a choice. */}
      <TextField source="email" label="Email" />
      <TextField source="displayName" label="Display name" emptyText="—" />
      <FunctionField label="Status" render={() => <StatusPills />} sortable={false} />
      <NumberField source="deckCount" label="Decks" {...tabular} />
      <NumberField source="collectionCount" label="Collection" {...tabular} />
      <NumberField source="journeyCount" label="Journeys" {...tabular} />
      <NumberField source="cardsJudged" label="Judged" {...tabular} />
      <DateField source="lastSeenAt" label="Last Seen" showTime emptyText="never" {...COMPACT_DATE_TIME} />
      <DateField source="createdAt" label="Joined" {...COMPACT_DATE} />
    </Datagrid>
  </List>
);

/** The admins-only view of the same list, so "who can reach this area" is one click rather than a filter to remember. */
export const PlatformAdminList = () => (
  <List
    resource="platform-admins"
    filters={userFilters}
    sort={{ field: "adminSince", order: "DESC" }}
    perPage={25}
    actions={<TopToolbar />}
    empty={false}
  >
    <Datagrid rowClick={(id) => `/users/${id}/show`} bulkActionButtons={false}>
      <TextField source="email" label="Email" />
      <TextField source="displayName" label="Display name" emptyText="—" />
      <TextField source="adminNote" label="Why" emptyText="—" />
      <DateField source="adminSince" label="Admin since" showTime />
      <DateField source="lastSeenAt" label="Last Seen" showTime emptyText="never" />
    </Datagrid>
  </List>
);

/**
 * One account, as tabs. Account is the record itself; Decks reads the account's saved decks, public and private, and
 * Collection its collection's totals, imports and a card search. Each such read is recorded in the audit log. Tabs
 * follow the URL, so React Admin mounts only the one shown: an admin who never opens Decks or Collection causes no
 * read of either.
 */
/** Edit, and the audit log filtered to this account: what it did and what was done to it or looked at. */
const UserShowActions = () => {
  const record = useRecordContext<AdminUser>();
  return (
    <TopToolbar>
      {record && (
        <Button component={RouterLink} to={`/audit-log?user=${record.id}`} label="Audit log">
          <ScrollText aria-hidden />
        </Button>
      )}
      <EditButton />
    </TopToolbar>
  );
};

export const UserShow = () => (
  <Show title={<UserTitle />} actions={<UserShowActions />}>
    <TabbedShowLayout>
      <TabbedShowLayout.Tab label="Account">
        <EmailField source="email" label="Email" />
        <TextField source="displayName" label="Display name" emptyText="—" />
        <FunctionField label="Status" render={() => <StatusPills />} />
        <TextField source="adminNote" label="Why they have it" emptyText="—" />
        <DateField source="adminSince" label="Admin since" showTime emptyText="—" />
        <DateField source="emailConfirmedAt" label="Email confirmed" showTime emptyText="not confirmed" />
        <DateField source="lastSeenAt" label="Last Seen" showTime emptyText="never" />
        <DateField source="createdAt" label="Joined" showTime />
        <NumberField source="deckCount" label="Saved decks" {...tabular} />
        <NumberField source="collectionCount" label="Collection entries" {...tabular} />
        <NumberField source="journeyCount" label="Journeys started" {...tabular} />
        <NumberField source="cardsJudged" label="Cards judged" {...tabular} />
        <TextField source="id" label="User id" />
      </TabbedShowLayout.Tab>
      <TabbedShowLayout.Tab label="Decks" path="decks">
        <UserDecks />
      </TabbedShowLayout.Tab>
      <TabbedShowLayout.Tab label="Collection" path="collection">
        <UserCollection />
      </TabbedShowLayout.Tab>
    </TabbedShowLayout>
  </Show>
);

/** Save alone: Delete lives in the danger section under the form, not one slip away from Save. */
const SaveOnlyToolbar = () => (
  <Toolbar>
    <SaveButton />
  </Toolbar>
);

export const UserEdit = () => (
  <Edit title={<UserTitle />} mutationMode="pessimistic" redirect="show">
    <SimpleForm sx={{ gap: 1.5, maxWidth: "48rem" }} toolbar={<SaveOnlyToolbar />}>
      <TextInput
        source="displayName"
        label="Display name"
        helperText="Shown on this person's public deck pages. Clearing it removes the name, not the account."
        slotProps={{ htmlInput: { maxLength: MAX_DISPLAY_NAME_CHARS } }}
        fullWidth
      />
      <BooleanInput
        source="isAdmin"
        label="Platform admin"
        helperText="Full access to this area. You cannot remove your own, and the last admin cannot be removed at all."
      />
      <TextInput
        source="adminNote"
        label="Why they have it"
        helperText="Recorded beside the grant so the admin list is still readable a year from now."
        slotProps={{ htmlInput: { maxLength: MAX_ADMIN_NOTE_CHARS } }}
        fullWidth
      />
      <BooleanInput
        source="banned"
        label="Banned"
        helperText="Blocks sign-in and is reversible. Their decks and collection stay. Remove platform admin access first."
      />
    </SimpleForm>
    <UserDangerZone />
  </Edit>
);
