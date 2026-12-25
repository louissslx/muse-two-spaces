import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { api } from "./api";
import { FIELDS } from "./shared";
import { CAPABILITY_CATEGORIES, CAPABILITY_ORIGINS, CAPABILITY_STATUSES, type CapabilityCategory, type CapabilityItem, type CapabilityOrigin, type CapabilityStatus } from "./capabilityModel";

function ChipRadioGroup<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-[var(--dim)]">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <label key={option} className="relative cursor-pointer">
            <input
              type="radio"
              name={name}
              value={option}
              aria-label={`${label}：${option}`}
              checked={value === option}
              onChange={() => onChange(option)}
              className="peer absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent"
            />
            <span className="inline-flex min-h-10 items-center rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--dim)] peer-checked:border-transparent peer-checked:bg-[var(--accent)] peer-checked:font-medium peer-checked:text-[var(--on-accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)] peer-focus-visible:ring-offset-1">
              {option}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CapabilityForm({
  initial,
  onDone,
  onChanged,
}: {
  initial: CapabilityItem | null;
  onDone: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState<CapabilityCategory>(
    initial?.category ?? "系统与工具",
  );
  const [origin, setOrigin] = useState<CapabilityOrigin>(
    initial?.origin ?? "GitHub外装",
  );
  const [status, setStatus] = useState<CapabilityStatus>(initial?.status ?? "偶尔");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? "");
  const [installedAt, setInstalledAt] = useState(initial?.installedAt ?? "");
  const [version, setVersion] = useState(initial?.version ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [formError, setFormError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const formId = useId().replace(/[^a-zA-Z0-9]/g, "");

  const save = useMutation({
    mutationFn: () => {
      // Editing a snapshot-derived item: fields still equal to the
      // derived default are omitted, so saving (say) a note does not
      // freeze the snapshot's name/category/description into the
      // registry where later snapshot updates could never reach them.
      // Status is omitted when it is the usage-derived value, so the
      // registered estimate underneath is not overwritten either.
      const derived = initial && !initial.standalone ? initial.derived : null;
      return api.upsertCapability({
        refKey: initial ? (initial.registryRefKey ?? initial.refKey) : "",
        fields: {
          ...(derived && name.trim() === derived.name
            ? {}
            : { name: name.trim() }),
          ...(derived && category === derived.category ? {} : { category }),
          ...(derived && origin === derived.origin ? {} : { origin }),
          ...(derived && description.trim() === derived.description
            ? {}
            : { description: description.trim() }),
          sourceUrl: sourceUrl.trim(),
          installedAt,
          version: version.trim(),
          ...(initial && initial.useCount > 0 && status === initial.status
            ? {}
            : { status }),
          note: note.trim(),
        },
      });
    },
    onSuccess: () => {
      onChanged();
      onDone();
    },
    onError: (error) => setFormError(error.message),
  });
  const remove = useMutation({
    // Delete every registry row behind the card: deleting only the
    // first left the other rows' overrides/usage in place, so
    // 恢复默认 did not actually restore defaults on merged cards.
    mutationFn: async () => {
      const refKeys = initial?.registryRows.map((r) => r.refKey) ?? [];
      for (const refKey of refKeys) {
        await api.deleteCapability({ refKey });
      }
    },
    onSuccess: () => {
      onChanged();
      onDone();
    },
    onError: (error) => setFormError(error.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setFormError("先填个名称");
      return;
    }
    save.mutate();
  };

  const inputClass =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm";
  const labelClass = "mb-1 block text-xs text-[var(--dim)]";

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-2.5 rounded-[var(--radius)] bg-[var(--surface)] p-4"
      aria-label={initial ? `编辑${initial.name}` : "登记新能力"}
    >
      <p className="text-sm font-semibold">
        {initial ? `编辑「${initial.name}」` : "登记新能力"}
      </p>
      <div>
        <label htmlFor={`cap-${formId}-name`} className={labelClass}>
          名称
        </label>
        <input
          id={`cap-${formId}-name`}
          {...FIELDS.upsertCapability.fields.name}
          aria-label="能力名称"
          placeholder="比如：示例视频编辑器"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      <ChipRadioGroup
        label="用途分类"
        name={`cap-${formId}-category`}
        options={CAPABILITY_CATEGORIES}
        value={category}
        onChange={setCategory}
      />
      <ChipRadioGroup
        label="来历"
        name={`cap-${formId}-origin`}
        options={CAPABILITY_ORIGINS}
        value={origin}
        onChange={setOrigin}
      />
      <ChipRadioGroup
        label="状态"
        name={`cap-${formId}-status`}
        options={CAPABILITY_STATUSES}
        value={status}
        onChange={setStatus}
      />
      <div>
        <label htmlFor={`cap-${formId}-desc`} className={labelClass}>
          一句话用途
        </label>
        <input
          id={`cap-${formId}-desc`}
          {...FIELDS.upsertCapability.fields.description}
          aria-label="一句话用途"
          placeholder="它是干什么的"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={`cap-${formId}-date`} className={labelClass}>
            安装/连接日期
          </label>
          <input
            id={`cap-${formId}-date`}
            {...FIELDS.upsertCapability.fields.installedAt}
            type="date"
            aria-label="安装或连接日期"
            value={installedAt}
            onChange={(e) => setInstalledAt(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={`cap-${formId}-version`} className={labelClass}>
            版本
          </label>
          <input
            id={`cap-${formId}-version`}
            {...FIELDS.upsertCapability.fields.version}
            aria-label="版本"
            placeholder="比如 v0.2.13"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>
      <div>
        <label htmlFor={`cap-${formId}-source`} className={labelClass}>
          来源链接
        </label>
        <input
          id={`cap-${formId}-source`}
          {...FIELDS.upsertCapability.fields.sourceUrl}
          aria-label="来源链接"
          placeholder="https://github.com/…（可不填）"
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor={`cap-${formId}-note`} className={labelClass}>
          备注
        </label>
        <input
          id={`cap-${formId}-note`}
          {...FIELDS.upsertCapability.fields.note}
          aria-label="备注"
          placeholder="限制、装在哪、注意事项（可不填）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </div>
      {formError && (
        <p role="alert" className="text-sm text-red-500">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {save.isPending ? "保存中…" : initial ? "保存" : "登记"}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm"
        >
          取消
        </button>
        {initial && initial.registryRows.length > 0 &&
          (confirmDelete ? (
            <>
              <button
                type="button"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
                className="rounded-full bg-red-600 px-3.5 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {initial.standalone ? "确认删除登记" : "确认恢复默认"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full border border-[var(--border)] px-3.5 py-1.5 text-sm"
              >
                再想想
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="ml-auto inline-flex items-center gap-1 text-sm text-red-500"
            >
              <Trash2 size={15} />
              {initial.standalone ? "删除登记" : "恢复默认"}
            </button>
          ))}
      </div>
    </form>
  );
}
