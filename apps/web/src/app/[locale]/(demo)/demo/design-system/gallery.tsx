"use client";

import { useMessages } from "../../../../../presentation/i18n";

import { ArrowRight, ChevronDown, Film, Layers, Play, Scissors, Trash2, Type } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Badge, StatusBadge, type Status } from "../../../../../presentation/ui/badge";
import { Banner } from "../../../../../presentation/ui/banner";
import { Button, IconButton } from "../../../../../presentation/ui/button";
import { Checkbox, Radio, RadioGroup, Switch } from "../../../../../presentation/ui/choices";
import { Dialog } from "../../../../../presentation/ui/dialog";
import { SearchField, Select, Textarea, TextField } from "../../../../../presentation/ui/fields";
import { ContextMenu, Menu, MenuItem } from "../../../../../presentation/ui/menu";
import { Progress } from "../../../../../presentation/ui/progress";
import { Slider } from "../../../../../presentation/ui/slider";
import {
  Avatar,
  Breadcrumb,
  Card,
  EmptyState,
  ErrorState,
  Kbd,
  Skeleton,
} from "../../../../../presentation/ui/surfaces";
import { SegmentedControl, Tabs } from "../../../../../presentation/ui/tabs";
import { Toast, ToastProvider, useToast } from "../../../../../presentation/ui/toast";
import { Tooltip } from "../../../../../presentation/ui/tooltip";
import styles from "./gallery.module.css";

const sizes = ["sm", "md", "lg"] as const;
const states = ["Default", "Hover", "Pressed", "Focus", "Disabled", "Loading"] as const;
const buttons = ["primary", "secondary", "ghost", "danger", "icon"] as const;
const tones = ["info", "success", "warning", "error"] as const;
const statuses = ["queued", "processing", "ready", "failed", "cancelled", "demo"] as const;
const contexts = ["projects", "media", "search"] as const;

function Example({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-ui-8 rounded-8 border border-dashed border-border-default bg-surface-sunken p-ui-12">
      <p className="ui-caption text-text-muted">{label}</p>
      {children}
    </div>
  );
}

function Family({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 content-start gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-16 sm:p-ui-20">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function ButtonExamples({ rtl }: { rtl: boolean }) {
  const labels = rtl
    ? { primary: "تصدير", secondary: "معاينة", ghost: "إلغاء", danger: "حذف", icon: "تشغيل" }
    : { primary: "Export", secondary: "Preview", ghost: "Cancel", danger: "Delete", icon: "Play" };
  return (
    <div className="grid gap-ui-12 lg:grid-cols-2">
      {buttons.map((variant) => (
        <Family key={variant} title={variant === "icon" ? "IconButton" : `Button / ${variant}`}>
          <div className="grid grid-cols-2 gap-ui-8 sm:grid-cols-3">
            {states.map((state) => (
              <Example key={state} label={state}>
                <div className="flex flex-wrap items-center gap-ui-12">
                  {sizes.map((size) => {
                    const stateProps = {
                      size,
                      disabled: state === "Disabled",
                      loading: state === "Loading",
                      "data-gallery-state": state,
                      "data-gallery-variant": variant,
                    };
                    return variant === "icon" ? (
                      <IconButton
                        key={size}
                        {...stateProps}
                        aria-label={labels[variant]}
                        icon={<Play size={16} strokeWidth={1.5} />}
                      />
                    ) : (
                      <Button key={size} {...stateProps} variant={variant}>
                        {labels[variant]}
                      </Button>
                    );
                  })}
                </div>
              </Example>
            ))}
            {variant !== "icon" && (
              <Example label="Icon only">
                <div className="flex flex-wrap items-center gap-ui-8">
                  {sizes.map((size) => (
                    <Button
                      key={size}
                      iconOnly
                      variant={variant}
                      size={size}
                      aria-label={labels[variant]}
                      icon={<ArrowRight size={16} strokeWidth={1.5} className="ui-mirror-rtl" />}
                    />
                  ))}
                </div>
              </Example>
            )}
          </div>
        </Family>
      ))}
    </div>
  );
}

function FieldExamples({ rtl }: { rtl: boolean }) {
  const name = rtl ? "مقابلة الاستوديو" : "Studio interview";
  const error = rtl ? "أدخل قيمة للمتابعة." : "Enter a value to continue.";
  return (
    <Family title="TextField / Textarea / Select / SearchField">
      <div className="grid gap-ui-8 sm:grid-cols-2 xl:grid-cols-4">
        {(["Default", "Focus", "Error", "Disabled"] as const).map((state) => {
          const props = {
            disabled: state === "Disabled",
            error: state === "Error" ? error : undefined,
            "data-gallery-state": state,
          };
          return (
            <Example key={state} label={state}>
              <TextField
                {...props}
                label={rtl ? "اسم المشروع" : "Project name"}
                helper={
                  state !== "Error"
                    ? rtl
                      ? "يظهر الاسم في قائمة المشاريع."
                      : "Shown in the project list."
                    : undefined
                }
                defaultValue={state === "Error" ? "" : name}
              />
              <Textarea
                {...props}
                label={rtl ? "تعليمات التحرير" : "Editing brief"}
                defaultValue={
                  state === "Error"
                    ? ""
                    : rtl
                      ? "اقطع فترات الصمت وأضف الترجمة."
                      : "Trim pauses and generate captions."
                }
              />
              <Select
                {...props}
                label={rtl ? "لغة الترجمة" : "Caption language"}
                defaultValue={state === "Error" ? "" : rtl ? "ar" : "en"}
              >
                <option value="" disabled>
                  {rtl ? "اختر لغة" : "Choose a language"}
                </option>
                <option value="en">English</option>
                <option value="ar">العربية</option>
              </Select>
              {state !== "Error" && (
                <SearchField
                  {...props}
                  label={rtl ? "ابحث في الوسائط" : "Search media"}
                  placeholder={rtl ? "البحث بالاسم أو النوع" : "Search names or types"}
                />
              )}
            </Example>
          );
        })}
      </div>
    </Family>
  );
}

function ChoiceExamples({ rtl }: { rtl: boolean }) {
  const media = rtl ? "الوسائط" : "Media";
  const projects = rtl ? "المشاريع" : "Projects";
  return (
    <>
      <Family title="Checkbox / Radio / Switch">
        <div className="grid gap-ui-8 sm:grid-cols-3">
          {["Default", "Focus", "Disabled"].map((state) => {
            const disabled = state === "Disabled";
            return (
              <Example key={state} label={state}>
                {[false, true, "mixed"].map((checked) => (
                  <div key={String(checked)} data-gallery-state={state}>
                    <Checkbox
                      label={rtl ? "تضمين الترجمة" : "Include captions"}
                      mixed={checked === "mixed"}
                      defaultChecked={checked === true}
                      disabled={disabled}
                    />
                  </div>
                ))}
                <div data-gallery-state={state}>
                  <RadioGroup label={rtl ? "مصدر الصوت" : "Audio source"} disabled={disabled}>
                    <Radio
                      value="original"
                      defaultChecked
                      label={rtl ? "الصوت الأصلي" : "Original audio"}
                    />
                    <Radio value="replacement" label={rtl ? "صوت بديل" : "Replacement audio"} />
                  </RadioGroup>
                  <Switch label={rtl ? "إظهار الشبكة" : "Show grid"} disabled={disabled} />
                  <Switch
                    label={rtl ? "إظهار الأدلة" : "Show guides"}
                    defaultChecked
                    disabled={disabled}
                  />
                </div>
              </Example>
            );
          })}
        </div>
      </Family>
      <Family title="Slider">
        <div className="grid gap-ui-8 sm:grid-cols-3">
          {["Default", "Focus", "Disabled"].map((state) => (
            <Example key={state} label={state}>
              <Slider
                label={rtl ? "الصوت" : "Volume"}
                defaultValue={64}
                formatValue={(value) => `${value}%`}
                disabled={state === "Disabled"}
                data-gallery-state={state}
              />
              <Slider
                kind="scrub"
                label={rtl ? "الموضع" : "Position"}
                defaultValue={12}
                max={58}
                step={1}
                formatValue={(value) => `00:${String(value).padStart(2, "0")}:00`}
                disabled={state === "Disabled"}
                data-gallery-state={state}
              />
            </Example>
          ))}
        </div>
      </Family>
      <Family title="Tabs / SegmentedControl">
        <div className="grid gap-ui-8 sm:grid-cols-2 xl:grid-cols-3">
          {["Default", "Focus", "Disabled"].flatMap((state) =>
            [false, true].map((second) => {
              const options = [
                {
                  value: "media",
                  label: media,
                  panel: media,
                  disabled: state === "Disabled" && second,
                },
                {
                  value: "projects",
                  label: projects,
                  panel: projects,
                  disabled: state === "Disabled" && !second,
                },
              ];
              const value = second ? "projects" : "media";
              return (
                <Example
                  key={`${state}-${value}`}
                  label={`${state} · ${second ? "Second" : "First"}`}
                >
                  <div data-gallery-state={state}>
                    <Tabs
                      label={rtl ? "مكتبة التحرير" : "Editing library"}
                      options={options}
                      defaultValue={value}
                    />
                  </div>
                  <div data-gallery-state={state}>
                    <SegmentedControl
                      label={rtl ? "محتوى المكتبة" : "Library content"}
                      options={options}
                      defaultValue={value}
                    />
                  </div>
                </Example>
              );
            }),
          )}
        </div>
      </Family>
    </>
  );
}

function DialogExample({ rtl, destructive = false }: { rtl: boolean; destructive?: boolean }) {
  const [open, setOpen] = useState(false);
  const action = destructive
    ? rtl
      ? "حذف المشروع"
      : "Delete project"
    : rtl
      ? "تصدير الفيديو"
      : "Export video";
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant={destructive ? "danger" : "secondary"} size="md">
          {action}
        </Button>
      }
      variant={destructive ? "destructive" : "default"}
      title={destructive ? `${action}${rtl ? "؟" : "?"}` : action}
      description={
        destructive
          ? rtl
            ? "سيُحذف المشروع ومخططه الزمني نهائيًا."
            : "This permanently removes the project and its timeline."
          : rtl
            ? "راجع الإعدادات قبل التصدير."
            : "Review the settings before starting your export."
      }
      cancelLabel={rtl ? "إلغاء" : "Cancel"}
      closeLabel={rtl ? "إغلاق" : "Close"}
      confirm={{ label: action, onConfirm: () => undefined }}
    />
  );
}

function ItemExamples({ rtl, destructive = false }: { rtl: boolean; destructive?: boolean }) {
  return (
    <>
      <MenuItem icon={<Layers size={16} strokeWidth={1.5} />} shortcut="Ctrl+D">
        {rtl ? "تكرار المقطع" : "Duplicate clip"}
      </MenuItem>
      <MenuItem icon={<Type size={16} strokeWidth={1.5} />} shortcut="F2">
        {rtl ? "إعادة تسمية المقطع" : "Rename clip"}
      </MenuItem>
      {destructive && (
        <>
          <hr className="border-border-default" role="separator" />
          <MenuItem tone="destructive" icon={<Trash2 size={16} strokeWidth={1.5} />} shortcut="Del">
            {rtl ? "حذف المقطع" : "Delete clip"}
          </MenuItem>
        </>
      )}
    </>
  );
}

function OverlayExamples({ rtl }: { rtl: boolean }) {
  const actions = rtl ? "إجراءات المقطع" : "Clip actions";
  const split = rtl ? "قسّم عند رأس التشغيل" : "Split at playhead";
  return (
    <div className="grid gap-ui-12 lg:grid-cols-2">
      <Family title="Menu / ContextMenu">
        <div className="grid gap-ui-8 sm:grid-cols-2">
          {[false, true].map((destructive) => (
            <Example
              key={String(destructive)}
              label={destructive ? "With destructive action" : "Actions"}
            >
              <Menu
                label={actions}
                heading={actions}
                icon={<ChevronDown size={16} strokeWidth={1.5} />}
              >
                <ItemExamples rtl={rtl} destructive={destructive} />
              </Menu>
              <ContextMenu label={rtl ? "قائمة السياق" : "Clip context menu"}>
                <ItemExamples rtl={rtl} destructive={destructive} />
              </ContextMenu>
            </Example>
          ))}
        </div>
      </Family>
      <Family title="MenuItem">
        <div className="grid gap-ui-8 sm:grid-cols-2">
          {["Default", "Hover", "Focus", "Disabled"].map((state) => (
            <Example key={state} label={state}>
              <div inert className="grid gap-ui-4">
                <MenuItem
                  data-gallery-state={state}
                  disabled={state === "Disabled"}
                  shortcut="Ctrl+D"
                  icon={<Layers size={16} strokeWidth={1.5} />}
                >
                  {rtl ? "تكرار المقطع" : "Duplicate clip"}
                </MenuItem>
                <MenuItem
                  data-gallery-state={state}
                  tone="destructive"
                  disabled={state === "Disabled"}
                  shortcut="Del"
                  icon={<Trash2 size={16} strokeWidth={1.5} />}
                >
                  {rtl ? "حذف المقطع" : "Delete clip"}
                </MenuItem>
              </div>
            </Example>
          ))}
        </div>
      </Family>
      <Family title="Tooltip / Dialog">
        <div className="grid gap-ui-8 sm:grid-cols-2">
          {(["above", "below"] as const).map((placement) => (
            <Example key={placement} label={placement}>
              <div className="flex justify-center">
                <Tooltip placement={placement} content={split}>
                  <IconButton
                    aria-label={rtl ? "تقسيم" : "Split"}
                    variant="secondary"
                    icon={<Scissors size={16} strokeWidth={1.5} />}
                  />
                </Tooltip>
              </div>
            </Example>
          ))}
          <Example label="Default">
            <DialogExample rtl={rtl} />
          </Example>
          <Example label="Destructive">
            <DialogExample rtl={rtl} destructive />
          </Example>
        </div>
      </Family>
    </div>
  );
}

const notices = {
  en: [
    ["Upload started", "Your file is being transferred."],
    ["Export is ready", "Download your video from Exports."],
    ["Audio needs review", "Check the track before exporting."],
    ["Upload failed", "Check your connection and retry."],
  ],
  ar: [
    ["بدأ الرفع", "يتم الآن نقل ملفك."],
    ["التصدير جاهز", "نزّل الفيديو من قسم التصدير."],
    ["الصوت يحتاج مراجعة", "راجع المسار قبل التصدير."],
    ["فشل الرفع", "تحقق من الاتصال وأعد المحاولة."],
  ],
} as const;

const toastNotices = {
  en: [
    ["Upload started", "Transfer has started."],
    ["Changes saved", "The project reflects your latest revision."],
    ["Connection interrupted", "Waiting for connectivity."],
    ["Export failed", "Open the job for recovery details."],
  ],
  ar: [
    ["بدأ الرفع", "بدأ نقل الملف."],
    ["حُفظت التغييرات", "يعرض المشروع الآن أحدث مراجعة."],
    ["انقطع الاتصال", "بانتظار عودة الاتصال."],
    ["فشل التصدير", "افتح المهمة للاطّلاع على خطوات الاسترداد."],
  ],
} as const;

function RestorableNotice({
  label,
  children,
}: {
  label: string;
  children: (dismiss: () => void) => ReactNode;
}) {
  const [dismissed, setDismissed] = useState(false);
  const specimen = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  function show(value: boolean) {
    changed.current = true;
    setDismissed(!value);
  }
  useLayoutEffect(() => {
    if (changed.current) {
      changed.current = false;
      specimen.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [dismissed]);
  return (
    <div ref={specimen}>
      {dismissed ? (
        <Button size="md" onClick={() => show(true)}>
          {label}
        </Button>
      ) : (
        children(() => show(false))
      )}
    </div>
  );
}

function NotificationExamples({ rtl }: { rtl: boolean }) {
  const { notify } = useToast();
  const dismissLabel = rtl ? "إغلاق الإشعار" : "Dismiss notification";
  const restore = (title: string) => (rtl ? `عرض «${title}» مجددًا` : `Show ${title} again`);
  return (
    <div className="grid gap-ui-12 lg:grid-cols-2">
      <Family title="Banner">
        {tones.map((tone, index) => {
          const [title, description] = notices[rtl ? "ar" : "en"][index]!;
          return (
            <RestorableNotice key={tone} label={restore(title)}>
              {(dismiss) => (
                <Banner
                  variant={tone}
                  title={title}
                  description={description}
                  dismissLabel={dismissLabel}
                  onDismiss={dismiss}
                />
              )}
            </RestorableNotice>
          );
        })}
        <Banner
          variant="demo"
          title={rtl ? "بيانات تجريبية — عمليات محاكاة" : "Demo data — simulated operations"}
          description={
            rtl
              ? "تطبق التغييرات على مساحة العمل التجريبية وحدها."
              : "Changes apply only to this demo workspace."
          }
        />
      </Family>
      <Family title="Toast">
        {tones.map((tone, index) => {
          const [title, description] = toastNotices[rtl ? "ar" : "en"][index]!;
          return (
            <Example key={tone} label={tone}>
              <RestorableNotice label={restore(title)}>
                {(dismiss) => (
                  <Toast
                    tone={tone}
                    title={title}
                    description={description}
                    dismissLabel={dismissLabel}
                    onDismiss={dismiss}
                  />
                )}
              </RestorableNotice>
              <div>
                <Button
                  size="sm"
                  onClick={() => notify({ tone, title, description, dismissLabel })}
                >
                  {rtl ? `عرض الإشعار — ${title}` : `Show toast — ${title}`}
                </Button>
              </div>
            </Example>
          );
        })}
      </Family>
    </div>
  );
}

function FeedbackExamples({ rtl }: { rtl: boolean }) {
  const stageNames = rtl ? ["الرفع", "المعالجة", "جاهز"] : ["Upload", "Process", "Ready"];
  const statusLabels: Record<Status, string> = {
    queued: "في الانتظار",
    processing: "قيد المعالجة",
    ready: "جاهز",
    failed: "فشل",
    cancelled: "ملغى",
    demo: "تجريبي",
  };
  return (
    <>
      <Family title="Badge / StatusBadge">
        <div className="flex flex-wrap gap-ui-8">
          <Badge>{rtl ? "مشروع" : "Project"}</Badge>
          {statuses.map((status) => (
            <StatusBadge
              key={status}
              status={status}
              label={rtl ? statusLabels[status] : undefined}
            />
          ))}
        </div>
      </Family>
      <Family title="Progress">
        <div className="grid gap-ui-8 sm:grid-cols-3">
          {(["active", "complete", "indeterminate"] as const).map((state) => (
            <Example key={state} label={state}>
              <Progress
                label={rtl ? "رفع الملف" : "Uploading file"}
                state={state}
                value={64}
                workingLabel={rtl ? "جارٍ العمل…" : "Working…"}
              />
              <Progress
                kind="circular"
                label={rtl ? "المعالجة" : "Processing"}
                state={state}
                value={64}
                workingLabel={rtl ? "قيد المعالجة" : "Processing"}
              />
              <Progress
                kind="stepper"
                label={rtl ? "مراحل الرفع" : "Upload stages"}
                currentStage={1}
                stages={stageNames}
                state={state}
                statusLabels={
                  rtl
                    ? { complete: "مكتمل", current: "قيد التنفيذ", pending: "في الانتظار" }
                    : undefined
                }
              />
            </Example>
          ))}
        </div>
      </Family>
      <Family title="Skeleton">
        <div className="grid items-start gap-ui-8 sm:grid-cols-3">
          {(["card", "list-row", "text-block"] as const).map((kind) => (
            <Example key={kind} label={kind}>
              <Skeleton kind={kind} />
            </Example>
          ))}
        </div>
      </Family>
    </>
  );
}

function ContentExamples({ rtl }: { rtl: boolean }) {
  const projectName = rtl ? "جولة في المدينة" : "City walk";
  const projectLabel = rtl ? "المشاريع" : "Projects";
  const empty = rtl
    ? ["لا توجد مشاريع بعد", "لا توجد وسائط بعد", "لا توجد نتائج"]
    : ["No projects yet", "No media yet", "No results"];
  const errors = rtl
    ? ["تعذر تحميل المشاريع", "تعذر تحميل الوسائط", "فشل البحث"]
    : ["Could not load projects", "Could not load media", "Search failed"];
  const recovery = rtl
    ? ["مشروع جديد", "رفع الوسائط", "مسح البحث"]
    : ["New project", "Upload media", "Clear search"];
  const guidance = rtl
    ? ["أنشئ مشروعًا لبدء التحرير.", "أضف وسائط لبدء التحرير.", "جرّب كلمة بحث أخرى."]
    : [
        "Create a project to start editing.",
        "Add media to start editing.",
        "Try a different search term.",
      ];
  return (
    <>
      <Family title="EmptyState / ErrorState">
        <div className="grid gap-ui-8 sm:grid-cols-3">
          {contexts.map((context, index) => (
            <Example key={context} label={context}>
              <EmptyState
                context={context}
                title={empty[index]}
                description={guidance[index]}
                action={
                  <Button size="sm" variant="primary">
                    {recovery[index]}
                  </Button>
                }
              />
              <ErrorState
                context={context}
                title={errors[index]}
                description={
                  rtl ? "حاول إعادة تحميل هذه الصفحة." : "Try again to reload this view."
                }
                action={<Button size="sm">{rtl ? "حاول مجددًا" : "Try again"}</Button>}
              />
            </Example>
          ))}
        </div>
      </Family>
      <div className="grid gap-ui-12 lg:grid-cols-2">
        <Family title="Avatar / Kbd">
          <div className="flex flex-wrap items-end gap-ui-16">
            {sizes.map((size) => (
              <div key={size} className="flex items-center gap-ui-4">
                <Avatar size={size} name={rtl ? "مريم أمين" : "Mariam Amin"} />
                <Avatar size={size} kind="fallback" name={rtl ? "عضو الفريق" : "Team member"} />
              </div>
            ))}
          </div>
          <div className="flex gap-ui-8">
            <Kbd>Esc</Kbd>
            <Kbd>Ctrl+D</Kbd>
          </div>
        </Family>
        <Family title="Breadcrumb">
          <Breadcrumb
            label={rtl ? "مسار التنقل في المشروع" : "Project breadcrumb"}
            items={[{ label: projectLabel, href: "#gallery-top" }, { label: projectName }]}
          />
          <Breadcrumb
            label={rtl ? "مسار التنقل في المحرّر" : "Editor breadcrumb"}
            items={[
              { label: projectLabel, href: "#gallery-top" },
              { label: projectName, href: "#gallery-top" },
              { label: rtl ? "تحرير" : "Edit" },
            ]}
          />
        </Family>
      </div>
      <Family title="Card">
        <div className="grid gap-ui-8 sm:grid-cols-2 xl:grid-cols-4">
          {["Default", "Hover", "Focus", "Archived"].map((state) => (
            <Example key={state} label={state}>
              <div data-gallery-state={state} data-gallery-card>
                <Card
                  title={projectName}
                  href="#gallery-top"
                  archivedLabel={state === "Archived" ? (rtl ? "مؤرشف" : "Archived") : undefined}
                  cover={
                    <div className="grid h-[100px] place-items-center">
                      <Film
                        size={24}
                        strokeWidth={1.5}
                        aria-hidden="true"
                        className="text-text-muted"
                      />
                    </div>
                  }
                >
                  <span className="ui-caption text-text-secondary">
                    {rtl ? "٣ مقاطع" : "3 clips"}
                  </span>
                </Card>
              </div>
            </Example>
          ))}
        </div>
      </Family>
    </>
  );
}

function DirectionExamples({ rtl, hidden }: { rtl: boolean; hidden: boolean }) {
  return (
    <section
      hidden={hidden}
      lang={rtl ? "ar" : "en"}
      dir={rtl ? "rtl" : "ltr"}
      className={styles.examples}
    >
      <h2 className="mb-ui-16 text-xl font-semibold">
        {rtl ? "العربية · من اليمين إلى اليسار" : "English · Left to right"}
      </h2>
      <ToastProvider label={rtl ? "الإشعارات" : "Notifications"}>
        <div className="grid gap-ui-12">
          <ButtonExamples rtl={rtl} />
          <FieldExamples rtl={rtl} />
          <ChoiceExamples rtl={rtl} />
          <OverlayExamples rtl={rtl} />
          <NotificationExamples rtl={rtl} />
          <FeedbackExamples rtl={rtl} />
          <ContentExamples rtl={rtl} />
        </div>
      </ToastProvider>
    </section>
  );
}

export function DesignSystemGallery() {
  const t = useMessages();
  const [theme, setTheme] = useState("dark");
  const [direction, setDirection] = useState("ltr");
  useEffect(() => {
    const root = document.documentElement;
    const original = root.getAttribute("data-theme");
    root.dataset.theme = theme;
    return () => {
      if (original == null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", original);
    };
  }, [theme]);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid max-w-[90rem] gap-ui-24 px-ui-12 py-ui-24 sm:px-ui-24 sm:py-ui-32"
    >
      <header id="gallery-top" className="grid gap-ui-12 border-b border-border-default pb-ui-20">
        <h1 className="text-latin-heading-1">{t.demo.gallery}</h1>
        <div className="flex flex-wrap items-center gap-x-ui-16 gap-y-ui-8">
          <SegmentedControl
            label={t.demo.galleryTheme}
            value={theme}
            onValueChange={setTheme}
            options={[
              { value: "dark", label: t.demo.galleryDark },
              { value: "light", label: t.demo.galleryLight },
            ]}
          />
          <SegmentedControl
            label={t.demo.galleryDirection}
            value={direction}
            onValueChange={setDirection}
            options={[
              {
                value: "ltr",
                label: (
                  <bdi lang="en" dir="ltr">
                    English · LTR
                  </bdi>
                ),
              },
              {
                value: "rtl",
                label: (
                  <bdi lang="ar" dir="rtl">
                    العربية · RTL
                  </bdi>
                ),
              },
            ]}
          />
        </div>
      </header>
      <DirectionExamples rtl={false} hidden={direction !== "ltr"} />
      <DirectionExamples rtl hidden={direction !== "rtl"} />
    </main>
  );
}
