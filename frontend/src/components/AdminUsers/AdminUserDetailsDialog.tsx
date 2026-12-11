import { useMutation, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { updateUser } from "~/api/admin.api";
import { useEntityMap } from "~/components/AdminRoles/adminUseQueries";
import AdminDialogFooter from "~/components/AdminUsers/common/AdminDialogFooter";
import { useStateReducer } from "~/hooks/useStateReducer";
import { getConfig } from "~/lib/runtimeConfig";
import { useShallowAuthStore } from "~/lib/state/auth";
import { USER_TYPES } from "~/types/entity.type";
import type { User } from "~/types/user.type";
import { Button } from "../ds/atoms/Button";
import { Select } from "../ds/atoms/Select";
import { Tag } from "../ds/atoms/Tag";
import { BaseDialog } from "../ds/dialogs/BaseDialog";
import {
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ds/dialogs/Dialog";
import SettingsMenu from "../ds/molecules/SettingsMenu";
import Icon from "../Icon";
import Tooltip from "../Tooltip";
import AdminDeleteUserDialog from "./AdminDeleteUserDialog";
import AdminRemoveUserFromEntityDialog from "./AdminRemoveUserFromEntityDialog";
import AdminResetUser2FADialog from "./AdminResetUser2FADialog";
import AdminResetUserPasswordDialog from "./AdminResetUserPasswordDialog";
import AdminUserStatus from "./AdminUserStatus";

const uiShowRemoveFromOrgFF = getConfig().ui.showRemoveFromOrg;

interface Props {
  user: User;
  onClose: () => void;
  roles?: string[];
  readOnly?: boolean;
}

interface UserInfo {
  permissions_uuid: User["permissions_uuid"];
}

interface BaseState extends UserInfo {
  generalInfoOpen: boolean;
  openDelete: boolean;
  openRemove: boolean;
  openResetPassword: boolean;
  openReset2FA: boolean;
}

const initialState = {
  generalInfoOpen: true,
  openDelete: false,
  openRemove: false,
  openResetPassword: false,
  openReset2FA: false,
};

function getBaseState(user: User | UserInfo, initial?: Partial<BaseState>) {
  return {
    permissions_uuid: user.permissions_uuid,
    ...(initial || {}),
  } as BaseState;
}

export default function AdminUserDetailsDialog({
  onClose,
  user,
  roles = [],
  readOnly = false,
}: Props) {
  const loggedInUser = useShallowAuthStore((s) => s.user);
  const [state, dispatch] = useStateReducer(getBaseState(user, initialState));

  const userInfo = useMemo(() => {
    const activeUser = user.status === "active";
    const sameUser = user.email === loggedInUser?.email;
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
    const lastLogin = user.last_login
      ? dayjs(user.last_login).locale("en").format("MMM D, YYYY h:mm A")
      : "-";

    return { activeUser, sameUser, fullName, lastLogin };
  }, [user, loggedInUser?.email]);

  useEffect(() => {
    dispatch(getBaseState(user));
  }, [user, dispatch]);

  const queryClient = useQueryClient();

  const userMutation = useMutation({
    mutationFn: async (data: Partial<User>) => updateUser(user.uuid, data),
    onSuccess: () => {
      toast.success("User updated successfully!", {
        description: `User ${user.email} has been updated`,
      });
      queryClient.invalidateQueries({
        queryKey: ["admin", "users"],
      });
      onClose();
    },
    onError: (err: { response: { data: { detail?: string } } }) => {
      const detail = err?.response?.data?.detail;
      toast.error(detail ?? "Something went wrong");
      console.error(err);
    },
  });
  const { data: entityMap = [] } = useEntityMap();
  const typeOptions = useMemo(
    () =>
      USER_TYPES.flatMap((type) =>
        entityMap
          .filter((item) => item.name === type)
          .map((item) => ({ label: item.name, value: item.uuid })),
      ),
    [entityMap],
  );

  const handleSubmit = useCallback(async () => {
    await userMutation.mutateAsync(getBaseState(state));
  }, [userMutation.mutateAsync, state]);

  return (
    <>
      <BaseDialog
        open={!!user}
        onClose={() => {
          dispatch({ openDelete: false });
          onClose();
        }}
        modal={true}
        focusOnOpen={false}
        className="max-w-md lg:max-w-3xl xl:max-w-5xl max-h-[760px] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>User Profile</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 pb-2">
          {readOnly && (
            <p data-testid="read-only-note" className="text-xs text-ds-text-caption">
              Only a superuser can change an admin or a superuser.
            </p>
          )}
          <SettingsMenu
            title="General information"
            canCollapse
            open={state.generalInfoOpen}
            onOpenChange={(open) => dispatch({ generalInfoOpen: open })}
            bodyClassName="space-y-3"
            rightElement={
              !userInfo.sameUser && !readOnly ? (
                <div className="flex items-center gap-1">
                  <Tooltip message="Reset 2FA" position="bottom">
                    <button
                      type="button"
                      data-testid="reset-2fa-button"
                      className="ws-small-navbar-btn flex items-center justify-center size-6 rounded"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ openReset2FA: true });
                      }}
                    >
                      <Icon id="lock-01" className="size-3.5" />
                    </button>
                  </Tooltip>
                  <Tooltip message="Reset password" position="bottom">
                    <button
                      type="button"
                      data-testid="reset-password-button"
                      className="ws-small-navbar-btn flex items-center justify-center size-6 rounded"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ openResetPassword: true });
                      }}
                    >
                      <Icon id="key-icon" className="size-3.5" />
                    </button>
                  </Tooltip>
                  {uiShowRemoveFromOrgFF && (
                    <Tooltip message="Remove from organization" position="bottom">
                      <button
                        type="button"
                        data-testid="remove-account-button"
                        className="ws-small-navbar-btn flex items-center justify-center size-6 rounded"
                        onClick={(e) => {
                          e.stopPropagation();
                          dispatch({ openRemove: true });
                        }}
                      >
                        <Icon id="slash-circle-01" className="size-3.5" />
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip message="Delete account" position="bottom">
                    <button
                      type="button"
                      data-testid="delete-account-button"
                      className="ws-small-navbar-btn flex items-center justify-center size-6 rounded"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ openDelete: true });
                      }}
                    >
                      <Icon id="trash-02" className="size-3.5" />
                    </button>
                  </Tooltip>
                </div>
              ) : undefined
            }
          >
            <div className="grid grid-cols-[100px_1fr] gap-4 items-center">
              <span className="font-medium">Name</span>
              <span className="text-ds-text-body">{userInfo.fullName || "-"}</span>
            </div>

            <div className="grid grid-cols-[100px_1fr] gap-4 items-center">
              <span className="font-medium">Email</span>
              <span className="text-ds-text-body">{user.email}</span>
            </div>

            <div className="grid grid-cols-[100px_1fr] gap-4 items-center">
              <span className="font-medium">Type</span>
              <div className="[&>*]:inline">
                <Select
                  className="inline-flex h-7 w-[120px] rounded-sm px-2"
                  options={typeOptions}
                  placeholder="Select type"
                  disabled={readOnly || !userInfo.activeUser || userInfo.sameUser}
                  value={state.permissions_uuid}
                  onValueChange={(permissions_uuid) => dispatch({ permissions_uuid })}
                />
              </div>
            </div>

            <div className="grid grid-cols-[100px_1fr] gap-4 items-start">
              <span className="font-medium pt-0.5">Roles</span>
              {roles.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {roles.map((role) => (
                    <Tag key={role} color="grey">
                      {role}
                    </Tag>
                  ))}
                </div>
              ) : (
                <span className="text-ds-text-body">-</span>
              )}
            </div>

            <div className="grid grid-cols-[100px_1fr] gap-4 items-center">
              <span className="font-medium">Status</span>
              <AdminUserStatus value={user.status} />
            </div>

            <div className="grid grid-cols-[100px_1fr] gap-4 items-center">
              <span className="font-medium">Last log in</span>
              <span data-testid="last-login" className="text-ds-text-body">
                {userInfo.lastLogin}
              </span>
            </div>
          </SettingsMenu>
        </div>
        {readOnly ? (
          <DialogFooter>
            <DialogClose asChild={true}>
              <Button variant="outlined" size="sm">
                Close
              </Button>
            </DialogClose>
          </DialogFooter>
        ) : (
          <AdminDialogFooter
            primaryButtonName="Save"
            onPrimaryButtonClick={handleSubmit}
          />
        )}
      </BaseDialog>
      {!!user && state.openDelete && (
        <AdminDeleteUserDialog
          open={state.openDelete}
          onClose={() => dispatch({ openDelete: false })}
          user={user}
          onConfirm={() => {
            onClose();
          }}
        />
      )}
      {!!user && state.openRemove && (
        <AdminRemoveUserFromEntityDialog
          open={state.openRemove}
          onClose={() => dispatch({ openRemove: false })}
          user={user}
          onConfirm={() => {
            onClose();
          }}
        />
      )}
      {!!user && state.openResetPassword && (
        <AdminResetUserPasswordDialog
          open={state.openResetPassword}
          onClose={() => dispatch({ openResetPassword: false })}
          user={user}
          onConfirm={() => {
            queryClient.invalidateQueries({
              queryKey: ["admin", "users"],
            });
          }}
        />
      )}
      {!!user && state.openReset2FA && (
        <AdminResetUser2FADialog
          open={state.openReset2FA}
          onClose={() => dispatch({ openReset2FA: false })}
          user={user}
          onConfirm={() => {
            onClose();
          }}
        />
      )}
    </>
  );
}
