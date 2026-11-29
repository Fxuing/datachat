import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { changePassword } from "../lib/api";
import { describeApiError } from "../lib/errors";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { useToast } from "./ui/toast";

interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChangePasswordDialog({ open, onOpenChange }: ChangePasswordDialogProps) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const resetForm = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setLocalError(null);
  };

  const mutation = useMutation({
    mutationFn: changePassword,
    onSuccess: () => {
      resetForm();
      onOpenChange(false);
      toast.success("密码已修改，其他设备会话已失效");
    },
  });

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && mutation.isPending) return;
    if (!nextOpen) {
      resetForm();
      mutation.reset();
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (mutation.isPending) return;
    setLocalError(null);
    if (!currentPassword) {
      setLocalError("请输入当前密码。");
      return;
    }
    if (newPassword.length < 8) {
      setLocalError("新密码至少 8 个字符。");
      return;
    }
    if (newPassword === currentPassword) {
      setLocalError("新密码不能与当前密码相同。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError("两次输入的新密码不一致。");
      return;
    }
    mutation.mutate({ currentPassword, newPassword });
  };

  const errorMessage =
    localError ??
    (mutation.error ? describeApiError(mutation.error, "修改密码失败，请稍后重试。") : null);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md gap-0 p-0">
        <DialogHeader>
          <DialogTitle>修改密码</DialogTitle>
          <DialogDescription>
            修改后当前登录保持有效，其他设备上的旧登录会话将立即失效。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-3.5 p-4">
            {errorMessage ? (
              <p
                role="alert"
                className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
              >
                {errorMessage}
              </p>
            ) : null}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-muted" htmlFor="self-current-password">
                当前密码
              </label>
              <Input
                id="self-current-password"
                type="password"
                value={currentPassword}
                maxLength={200}
                disabled={mutation.isPending}
                autoComplete="current-password"
                placeholder="请输入当前密码"
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-muted" htmlFor="self-new-password">
                新密码
              </label>
              <Input
                id="self-new-password"
                type="password"
                value={newPassword}
                maxLength={200}
                disabled={mutation.isPending}
                autoComplete="new-password"
                placeholder="至少 8 个字符"
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-muted" htmlFor="self-confirm-password">
                确认新密码
              </label>
              <Input
                id="self-confirm-password"
                type="password"
                value={confirmPassword}
                maxLength={200}
                disabled={mutation.isPending}
                autoComplete="new-password"
                placeholder="再次输入新密码"
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={mutation.isPending}
              onClick={() => handleClose(false)}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={mutation.isPending}>
              {mutation.isPending ? "保存中…" : "确认修改"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
