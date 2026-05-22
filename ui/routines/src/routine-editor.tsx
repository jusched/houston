/**
 * RoutineEditor — single screen for both creating and editing a routine.
 *
 * Layout: white canvas (matches app shell), single header bar at the top,
 * scrolling body composed of typographic sections separated by hairlines.
 * The composer hero is the only "boxed" element — it's the substance of the
 * routine — everything else is plain settings rows.
 */
import { useMemo, useState } from "react"
import {
  cn,
  Button,
  Switch,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@houston-ai/core"
import {
  ArrowLeft,
  Play,
  Pause,
  Square,
  Trash2,
  Globe,
  CalendarClock,
  MoreHorizontal,
  Check,
  Plus,
  X,
  Plug,
} from "lucide-react"
import type { Routine, RoutineRun } from "./types"
import { ScheduleBuilder } from "./schedule-builder"
import { RunHistory } from "./run-history"
import { nextFire, describeNextFire } from "./next-fire"
import { useNow } from "./use-now"

export interface RoutineFormData {
  name: string
  description: string
  prompt: string
  schedule: string
  suppress_when_silent: boolean
  /** IANA timezone override. `null`/empty means use the account default. */
  timezone?: string | null
  /** Composio toolkit slugs this routine uses. */
  integrations: string[]
}

export interface RoutineEditorProps {
  value: RoutineFormData
  onChange: (patch: Partial<RoutineFormData>) => void
  onBack: () => void
  onSubmit: () => void
  /** Falsy = "new" mode. Provide the existing routine to enter edit mode. */
  routine?: Routine
  runs?: RoutineRun[]
  onRunNow?: () => void
  /** Disable the "Run now" button while a manual-run request is in flight.
   *  Guards against spam-click races where the disk-state `running` row
   *  hasn't propagated through TanStack invalidation yet — without this,
   *  each extra click queues a redundant request that the engine then
   *  rejects with 409 (or, on older builds, recorded as a conflict-error
   *  row in run history). */
  runNowPending?: boolean
  /** Stop an in-flight run. When present + a run is `running`, the header
   *  "Run now" button swaps to "Stop" and the matching run row shows a stop
   *  control. */
  onCancelRun?: (runId: string) => void
  onToggle?: (enabled: boolean) => void
  onDelete?: () => void
  onViewActivity?: (activityId: string) => void
  /** IANA tz of the user's account preference, used for the "next run" hint. */
  accountTimezone: string
  /** Disable Save when the form hasn't actually been touched. */
  hasChanges?: boolean
  /** Available Composio integrations to select from. */
  availableIntegrations?: Array<{ toolkit: string; name: string; logoUrl?: string }>
  /** UI string localizations. */
  labels?: {
    integrationsTitle?: string
    integrationsPlaceholder?: string
    addIntegration?: string
    searchPlaceholder?: string
    noIntegrationsFound?: string
  }
}

const COMMON_TIMEZONES = [
  "UTC",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Bogota",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Madrid",
  "Europe/Berlin",
  "Europe/Athens",
  "Africa/Lagos",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
]

function listTimezones(): string[] {
  try {
    const supported = (
      Intl as { supportedValuesOf?: (k: string) => string[] }
    ).supportedValuesOf?.("timeZone")
    if (supported && supported.length) return supported
  } catch {
    // fall through
  }
  return COMMON_TIMEZONES
}

// ----- Building blocks -----

/**
 * Gray card on the white page. Calm, low-contrast. Important sub-elements
 * (inputs, callouts) sit inside as white "wells" so the eye knows where to
 * land and where to type.
 */
function SectionCard({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-xl bg-secondary px-5 py-5">
      <h3 className="text-sm font-medium text-foreground mb-4">{title}</h3>
      <div className="space-y-4">{children}</div>
    </section>
  )
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
      {children}
    </label>
  )
}

const baseFieldClass = cn(
  "w-full rounded-lg border border-border/20 bg-background px-3 py-2 text-sm",
  "text-foreground placeholder:text-muted-foreground/60",
  "transition-shadow duration-200",
  "focus:outline-none focus:shadow-sm",
)

function fallbackLogo(toolkit: string): string {
  return `https://www.google.com/s2/favicons?domain=${toolkit}.com&sz=128`
}

function IntegrationLogo({
  name,
  logoUrl,
  className = "size-4",
}: {
  name: string
  logoUrl?: string
  className?: string
}) {
  const [broken, setBroken] = useState(false)
  const resolvedUrl = logoUrl || fallbackLogo(name.toLowerCase())

  if (broken) {
    return (
      <span
        className={cn(
          className,
          "rounded-[4px] bg-accent flex items-center justify-center text-[9px] font-semibold text-muted-foreground shrink-0 select-none",
        )}
        title={name}
      >
        {name.charAt(0).toUpperCase()}
      </span>
    )
  }

  return (
    <img
      src={resolvedUrl}
      alt={name}
      title={name}
      className={cn(className, "rounded-[4px] object-contain shrink-0 bg-background")}
      onError={() => setBroken(true)}
    />
  )
}

// ----- Main -----

export function RoutineEditor({
  value,
  onChange,
  onBack,
  onSubmit,
  routine,
  runs = [],
  onRunNow,
  runNowPending,
  onCancelRun,
  onToggle,
  onDelete,
  onViewActivity,
  accountTimezone,
  hasChanges,
  availableIntegrations = [],
  labels,
}: RoutineEditorProps) {
  const [open, setOpen] = useState(false)
  const runningRun = runs.find((r) => r.status === "running")
  const isEdit = !!routine
  const canSubmit =
    !!value.name.trim() &&
    !!value.prompt.trim() &&
    !!value.schedule.trim() &&
    (!isEdit || hasChanges !== false)

  const timezones = useMemo(listTimezones, [])
  const tzValue = value.timezone ?? ""
  const effectiveTz = value.timezone || accountTimezone

  // Live "next run" preview, ticking every minute.
  const now = useNow(60_000)
  const next = useMemo(
    () => (value.schedule ? nextFire(value.schedule, effectiveTz, now) : null),
    [value.schedule, effectiveTz, now],
  )
  const nextDescr = next ? describeNextFire(next, effectiveTz, now) : null

  // Header title — live, mirrors what the user is typing.
  const headerTitle = isEdit
    ? value.name.trim() || routine?.name || "Untitled routine"
    : "New routine"
  const hasOverflow = isEdit && (onToggle || onDelete)

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background">
      {/* Single action bar: back · context · primary on right */}
      <header className="px-4 py-2.5 shrink-0">
        <div className="max-w-3xl mx-auto flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onBack}
            aria-label="Back to routines"
          >
            <ArrowLeft className="size-4" />
          </Button>

          <p className="text-sm font-medium text-foreground truncate min-w-0 flex-1">
            {headerTitle}
          </p>

          <div className="flex items-center gap-1.5 shrink-0">
            {isEdit && runningRun && onCancelRun ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onCancelRun(runningRun.id)}
              >
                <Square className="size-3.5" />
                Stop
              </Button>
            ) : (
              isEdit &&
              onRunNow && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onRunNow}
                  disabled={runNowPending}
                >
                  <Play className="size-3.5" />
                  {runNowPending ? "Starting…" : "Run now"}
                </Button>
              )
            )}
            <Button onClick={onSubmit} size="sm" disabled={!canSubmit}>
              {isEdit ? "Save changes" : "Create routine"}
            </Button>
            {hasOverflow && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="More actions"
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  {onToggle && routine && (
                    <DropdownMenuItem onClick={() => onToggle(!routine.enabled)}>
                      <Pause className="size-3.5" />
                      {routine.enabled ? "Pause routine" : "Resume routine"}
                    </DropdownMenuItem>
                  )}
                  {onDelete && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={onDelete}>
                        <Trash2 className="size-3.5" />
                        Delete routine
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </header>

      {/* Scrollable body — white canvas, gray cards stack vertically */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-6 pt-3 pb-12 space-y-3">
          {/* Hero composer — gray card holding three labeled white-well fields */}
          <section className="rounded-xl bg-secondary p-5 space-y-4">
            <div>
              <FieldLabel>Name</FieldLabel>
              <input
                type="text"
                value={value.name}
                onChange={(e) => onChange({ name: e.target.value })}
                placeholder="e.g. Morning standup"
                className={cn(
                  "w-full px-3 py-2 text-sm text-foreground",
                  "placeholder:text-muted-foreground/60",
                  "bg-background border border-black/[0.04] rounded-lg",
                  "outline-none transition-shadow duration-200",
                  "focus:shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
                )}
                autoFocus={!isEdit}
              />
            </div>
            <div>
              <FieldLabel>Description</FieldLabel>
              <input
                type="text"
                value={value.description}
                onChange={(e) => onChange({ description: e.target.value })}
                placeholder="Optional — what this routine is for"
                className={cn(
                  "w-full px-3 py-2 text-sm text-foreground",
                  "placeholder:text-muted-foreground/60",
                  "bg-background border border-black/[0.04] rounded-lg",
                  "outline-none transition-shadow duration-200",
                  "focus:shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
                )}
              />
            </div>
            <div>
              <FieldLabel>Prompt</FieldLabel>
              <textarea
                value={value.prompt}
                onChange={(e) => onChange({ prompt: e.target.value })}
                placeholder="What should the agent do when this runs?"
                rows={5}
                className={cn(
                  "w-full px-3 py-2 text-sm text-foreground leading-relaxed",
                  "placeholder:text-muted-foreground/60",
                  "bg-background border border-black/[0.04] rounded-lg",
                  "outline-none resize-none transition-shadow duration-200",
                  "focus:shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
                )}
              />
            </div>
          </section>

          <SectionCard title="When it runs">
            <ScheduleBuilder
              value={value.schedule}
              onChange={(schedule) => onChange({ schedule })}
            />

            <div>
              <FieldLabel>Timezone</FieldLabel>
              <div className="relative">
                <Globe className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
                <select
                  value={tzValue}
                  onChange={(e) =>
                    onChange({
                      timezone: e.target.value === "" ? null : e.target.value,
                    })
                  }
                  className={cn(
                    baseFieldClass,
                    "pl-9 appearance-none cursor-pointer",
                  )}
                >
                  <option value="">
                    Account default · {accountTimezone}
                  </option>
                  {timezones.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live "Next run" callout — white well inside the gray card */}
            <div className="flex items-start gap-3 rounded-lg bg-background border border-black/[0.04] px-4 py-3">
              <CalendarClock
                className="size-4 text-muted-foreground mt-0.5 shrink-0"
                strokeWidth={1.75}
              />
              <div className="min-w-0 flex-1">
                {nextDescr ? (
                  <>
                    <p className="text-sm text-foreground tabular-nums">
                      Next run {nextDescr.relative}
                    </p>
                    <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
                      {nextDescr.absolute}
                      <span className="text-muted-foreground/60">
                        {" "}· {effectiveTz}
                      </span>
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-muted-foreground">
                      Schedule preview
                    </p>
                    <p className="text-xs text-muted-foreground/70 mt-0.5">
                      Pick a valid schedule to see when this routine will fire.
                    </p>
                  </>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard title={labels?.integrationsTitle || "Required integrations"}>
            <div className="space-y-3.5">
              <div className="flex flex-wrap gap-2 items-center min-h-[36px] p-1.5 rounded-lg bg-background border border-black/[0.04]">
                {value.integrations.length === 0 ? (
                  <span className="text-xs text-muted-foreground/60 px-2 py-1 flex items-center gap-1.5 select-none">
                    <Plug className="size-3.5" />
                    {labels?.integrationsPlaceholder || "No integrations selected. This routine will run with baseline tools only."}
                  </span>
                ) : (
                  value.integrations.map((slug) => {
                    const match = availableIntegrations.find((a) => a.toolkit === slug)
                    const dispName = match?.name || slug
                    return (
                      <span
                        key={slug}
                        className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-md bg-secondary text-xs text-foreground font-medium border border-border/20 transition-all duration-150 animate-in fade-in zoom-in-95"
                      >
                        <IntegrationLogo name={dispName} logoUrl={match?.logoUrl} className="size-3.5" />
                        <span>{dispName}</span>
                        <button
                          type="button"
                          onClick={() => {
                            onChange({
                              integrations: value.integrations.filter((i) => i !== slug),
                            })
                          }}
                          className="p-0.5 rounded-sm hover:bg-black/[0.06] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    )
                  })
                )}
              </div>

              <div className="flex justify-start">
                <Popover open={open} onOpenChange={setOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-foreground cursor-pointer">
                      <Plus className="size-3.5" />
                      {labels?.addIntegration || "Add integration"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[300px] p-0 overflow-hidden">
                    <Command className="h-[280px]">
                      <CommandInput placeholder={labels?.searchPlaceholder || "Search integrations..."} />
                      <CommandList className="max-h-[240px]">
                        <CommandEmpty className="py-4 text-xs text-muted-foreground text-center">
                          {labels?.noIntegrationsFound || "No integrations found"}
                        </CommandEmpty>
                        <CommandGroup>
                          {availableIntegrations.map((app) => {
                            const isSelected = value.integrations.includes(app.toolkit)
                            return (
                              <CommandItem
                                key={app.toolkit}
                                value={app.name}
                                onSelect={() => {
                                  if (isSelected) {
                                    onChange({
                                      integrations: value.integrations.filter((i) => i !== app.toolkit),
                                    })
                                  } else {
                                    onChange({
                                      integrations: [...value.integrations, app.toolkit],
                                    })
                                  }
                                }}
                                className="flex items-center justify-between px-2.5 py-2 cursor-pointer text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <IntegrationLogo name={app.name} logoUrl={app.logoUrl} className="size-4" />
                                  <span className="truncate text-foreground font-medium">{app.name}</span>
                                </div>
                                {isSelected && <Check className="size-3.5 text-foreground shrink-0" />}
                              </CommandItem>
                            )
                          })}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Behavior">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm text-foreground">
                  Only notify when relevant
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  If the agent has nothing to report, the run won't surface on
                  the board.
                </p>
              </div>
              <Switch
                checked={value.suppress_when_silent}
                onCheckedChange={(checked) =>
                  onChange({ suppress_when_silent: checked })
                }
                aria-label="Only notify when relevant"
              />
            </div>
          </SectionCard>

          {isEdit && (
            <SectionCard title="Recent runs">
              <RunHistory
                runs={runs}
                onViewActivity={onViewActivity}
                onCancelRun={onCancelRun}
              />
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  )
}
