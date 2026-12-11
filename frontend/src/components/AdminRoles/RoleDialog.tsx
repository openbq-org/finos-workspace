import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import {
  deleteEntityRole,
  patchEntityRole,
  postEntityRole,
} from "~/api/entity_roles.api";
import type { SharingLevel } from "~/lib/state/access";
import { Button } from "../ds/atoms/Button";
import { Checkbox } from "../ds/atoms/Checkbox";
import { FormInput } from "../ds/atoms/Input";
import { FormSelect } from "../ds/atoms/Select";
import { Tag } from "../ds/atoms/Tag";
import { FormTextarea } from "../ds/atoms/TextArea";
import { BaseDialog } from "../ds/dialogs/BaseDialog";
import { ConfirmDialog } from "../ds/dialogs/ConfirmDialog";
import { DialogFooter, DialogTitle } from "../ds/dialogs/Dialog";
import { Form, FormField } from "../ds/molecules/Form";
import { cn } from "../ds/utils";
import { useUsers } from "./adminUseQueries";
import RoleMembers from "./RoleMembers";
import type { RoleSettings, RoleT } from "./types";

interface User {
  name: string;
  email: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  mode: "create" | "edit";
  initialData?: RoleT;
  roles: string[];
}

const SHARING_OPTIONS: { value: SharingLevel; label: string }[] = [
  { value: "none", label: "None" },
  { value: "receive", label: "Receive only" },
  { value: "share", label: "Can share" },
];

const limit = z
  .object({ none: z.boolean(), value: z.string().trim() })
  .refine((l) => l.none || /^\d+$/.test(l.value), {
    message: "Enter a whole number",
    path: ["value"],
  });

const createRoleSchema = (initialData: RoleT | undefined, roles: string[]) =>
  z
    .object({
      name: z.string().min(1, "Name is required"),
      description: z.string().optional(),
      users: z.array(z.string()).optional(),
      sharing: z.enum(["none", "receive", "share"]),
      copilot_calls_day: limit,
      copilot_tokens_day: limit,
      upload_size_gb: limit,
    })
    .refine(
      (data) => {
        if (
          (initialData &&
            data.name !== initialData.name &&
            roles.includes(data.name)) ||
          (!initialData && roles.includes(data.name))
        ) {
          return false;
        }
        return true;
      },
      {
        message: "Role name already exists",
        path: ["name"],
      },
    );

type RoleForm = z.infer<ReturnType<typeof createRoleSchema>>;

type LimitForm = RoleForm["copilot_calls_day"];

const limitForm = (value: number | null | undefined): LimitForm =>
  value == null ? { none: true, value: "" } : { none: false, value: String(value) };
const limitValue = (limit: LimitForm) => (limit.none ? null : Number(limit.value));

function roleFormValues(role: RoleT | undefined): RoleForm {
  return {
    name: role?.name ?? "",
    description: role?.description ?? "",
    users: role?.users ?? [],
    sharing: role?.sharing ?? "none",
    copilot_calls_day: limitForm(role?.copilot_calls_day),
    copilot_tokens_day: limitForm(role?.copilot_tokens_day),
    upload_size_gb: limitForm(role?.upload_size_gb),
  };
}

function roleSettings(values: RoleForm, role: RoleT | undefined): RoleSettings {
  return {
    sharing: values.sharing,
    copilot_calls_day: limitValue(values.copilot_calls_day),
    copilot_tokens_day: limitValue(values.copilot_tokens_day),
    upload_size_gb: limitValue(values.upload_size_gb),
    search_web: role?.search_web ?? true,
    fetch_from_web: role?.fetch_from_web ?? true,
  };
}

const LIMIT_FIELDS = [
  { name: "copilot_calls_day", label: "Agent calls per day" },
  { name: "copilot_tokens_day", label: "Agent tokens per day" },
  { name: "upload_size_gb", label: "Upload size (GB)" },
] as const;

export function RoleDialog(props: Props) {
  const { open, onClose, mode, initialData, roles } = props;
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const queryClient = useQueryClient();
  const { data: usersData = [], isLoading: isLoadingUsers, refetch } = useUsers();
  const [entityUsers, setEntityUsers] = useState<User[]>([]);

  useEffect(() => {
    if (usersData.length === 0) return;
    const transformedUsers = usersData
      .filter((user) => user.permissions_uuid)
      .map((user) => ({
        name: user.fullName || `${user.first_name} ${user.last_name}`,
        email: user.email,
      }));
    setEntityUsers(transformedUsers);
  }, [usersData]);

  useEffect(() => {
    if (open) refetch();
  }, [open, refetch]);

  const resolver = useMemo(
    () => zodResolver(createRoleSchema(initialData, roles)),
    [initialData, roles],
  );

  const form = useForm<RoleForm>({
    resolver,
    mode: "onChange",
    defaultValues: roleFormValues(initialData),
  });

  useEffect(() => {
    if (mode === "edit" && initialData) {
      form.reset(roleFormValues(initialData));
      form.trigger();
    } else if (mode === "create") {
      form.reset(roleFormValues(undefined));
    }
  }, [mode, initialData, open, form]);

  const createMutation = useMutation({
    mutationFn: postEntityRole,
    onSuccess: (_data, variables) => {
      queryClient.refetchQueries({ queryKey: ["roles"] });
      form.reset(roleFormValues(variables));
      toast.success("Role created");
      onClose();
    },
    onError: () => toast.error("Failed to create role"),
  });

  const updateMutation = useMutation({
    mutationFn: patchEntityRole,
    onSuccess: (_data, variables) => {
      queryClient.refetchQueries({ queryKey: ["roles"] });
      form.reset(roleFormValues(variables));
      toast.success("Role updated");
      onClose();
    },
    onError: () => toast.error("Failed to update role"),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteEntityRole,
    onSuccess: () => {
      queryClient.refetchQueries({ queryKey: ["roles"] });
      toast.success("Role deleted");
      onClose();
    },
    onError: () => toast.error("Failed to delete role"),
  });

  const handleSubmit = useCallback(
    async (data: RoleForm) => {
      const role = {
        name: data.name,
        description: data.description ?? "",
        users: data.users ?? [],
        ...roleSettings(data, initialData),
      };
      if (mode === "edit" && initialData) {
        await updateMutation.mutateAsync({ ...initialData, ...role });
      } else {
        await createMutation.mutateAsync({
          ...role,
          uuid: crypto.randomUUID(),
          createdAt: Date.now(),
        });
      }
    },
    [mode, initialData, updateMutation.mutateAsync, createMutation.mutateAsync],
  );

  const handleDelete = useCallback(async () => {
    if (initialData) {
      await deleteMutation.mutateAsync(initialData.uuid);
    }
    setDeleteConfirmOpen(false);
  }, [deleteMutation.mutateAsync, initialData]);

  const users = form.watch("users") ?? [];

  const requestClose = useCallback(() => {
    if (form.formState.isDirty) {
      setDiscardConfirmOpen(true);
    } else {
      onClose();
    }
  }, [form, onClose]);

  const handleDiscard = useCallback(() => {
    form.reset(roleFormValues(initialData));
    setDiscardConfirmOpen(false);
    onClose();
  }, [form, initialData, onClose]);

  const isSaving =
    createMutation.isPending || updateMutation.isPending || form.formState.isSubmitting;

  const title = mode === "create" ? "Create role" : "Edit role";
  const saveLabel = isSaving
    ? "Saving…"
    : mode === "create"
      ? "Create role"
      : "Save changes";

  return (
    <>
      <BaseDialog
        open={open}
        onClose={requestClose}
        onPointerDownOutside={(e) => e.preventDefault()}
        className="max-w-md lg:max-w-2xl max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        <div className="flex items-center gap-2">
          <DialogTitle
            className={cn({
              "pr-0": form.formState.isDirty,
            })}
          >
            {title}
          </DialogTitle>
          {form.formState.isDirty && (
            <Tag color="grey" className="shrink-0">
              Unsaved
            </Tag>
          )}
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)}>
            <div className="mb-4 flex flex-col gap-2">
              <FormField
                name="name"
                control={form.control}
                render={({ field }) => (
                  <FormInput
                    label="Name"
                    className="h-8"
                    placeholder="Enter name"
                    error={!!form.formState.errors.name}
                    message={form.formState.errors.name?.message}
                    {...field}
                  />
                )}
              />

              <FormField
                name="description"
                control={form.control}
                render={({ field }) => (
                  <FormTextarea
                    label={
                      <p>
                        Description
                        <span className="text-ds-text-caption italic"> (optional)</span>
                      </p>
                    }
                    placeholder="Describe the purpose of this role"
                    {...field}
                  />
                )}
              />

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-2">
                <FormField
                  name="sharing"
                  control={form.control}
                  render={({ field }) => (
                    <FormSelect label="Sharing" options={SHARING_OPTIONS} {...field} />
                  )}
                />
                {LIMIT_FIELDS.map(({ name, label }) => {
                  const none = form.watch(`${name}.none`);
                  return (
                    <div key={name} className="flex flex-col gap-1">
                      <FormField
                        name={`${name}.value`}
                        control={form.control}
                        render={({ field }) => (
                          <FormInput
                            type="number"
                            label={label}
                            className="h-8"
                            disabled={none}
                            placeholder={none ? "No limit" : "Enter a whole number"}
                            error={!none && !!form.formState.errors[name]?.value}
                            message={
                              none
                                ? undefined
                                : form.formState.errors[name]?.value?.message
                            }
                            {...field}
                            value={none ? "" : field.value}
                          />
                        )}
                      />
                      <FormField
                        name={`${name}.none`}
                        control={form.control}
                        render={({ field }) => (
                          <Checkbox
                            label="No limit"
                            aria-label={`${label}: no limit`}
                            labelClassName="max-w-none whitespace-nowrap ml-1"
                            checked={field.value}
                            onCheckedChange={(checked) => {
                              field.onChange(checked === true);
                              form.trigger(name);
                            }}
                          />
                        )}
                      />
                    </div>
                  );
                })}
              </div>

              <FormField
                name="users"
                control={form.control}
                render={({ field }) => (
                  <RoleMembers
                    value={field.value ?? []}
                    onChange={field.onChange}
                    entityUsers={entityUsers}
                    isLoading={isLoadingUsers}
                  />
                )}
              />
            </div>

            <DialogFooter>
              {mode === "edit" && (
                <Button
                  variant="danger"
                  size="sm"
                  type="button"
                  onClick={() => setDeleteConfirmOpen(true)}
                  className="mr-auto"
                  disabled={isSaving}
                >
                  Delete role
                </Button>
              )}
              <Button
                variant="outlined"
                size="sm"
                type="button"
                onClick={requestClose}
                disabled={isSaving}
              >
                Cancel
              </Button>
              <Button
                disabled={
                  !form.formState.isValid || !form.formState.isDirty || isSaving
                }
                size="sm"
                type="submit"
              >
                {saveLabel}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </BaseDialog>

      <ConfirmDialog
        open={discardConfirmOpen}
        onClose={() => setDiscardConfirmOpen(false)}
        title="Discard changes?"
        description="Any unsaved changes will be lost."
        confirmButton={
          <Button variant="danger" size="sm" onClick={handleDiscard}>
            Discard
          </Button>
        }
        cancelText="Keep editing"
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title="Delete role"
        description="Are you sure you want to continue? This role will be permanently deleted."
        confirmButton={
          <Button variant="danger" size="sm" onClick={handleDelete}>
            Yes, Delete
          </Button>
        }
        cancelText="Cancel"
      />
    </>
  );
}
