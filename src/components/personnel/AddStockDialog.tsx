'use client'

import { useMemo, useRef, useState, useTransition } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useMasterData } from '@/hooks/use-master-data'
import { cn } from '@/lib/utils'
import {
  generateStockAccountCode,
  saveInventoryItem,
} from '@/app/personnel/stocks/actions'

const NONE = '__none__'

function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string
  required?: boolean
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label>
        {label}
        {required ? (
          <span className="text-red-600" aria-hidden="true">
            {' '}
            *
          </span>
        ) : null}
      </Label>
      {children}
      {hint ? <p className="text-[11px] text-navy-500">{hint}</p> : null}
    </div>
  )
}

/**
 * Add a stock line directly from the Stocks page (personnel + Super Admin).
 * Only the fields that drive the ledger are collected: title, quantity, unit,
 * location, and optional unit cost. The account code is system-owned and
 * generated as `STK-xxxx-xxxx`, exactly like delivery item codes.
 */
export function AddStockDialog({
  onSaved,
  triggerClassName,
}: {
  onSaved?: () => void
  triggerClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const master = useMasterData()

  const [itemName, setItemName] = useState('')
  const [accountCode, setAccountCode] = useState('')
  const [generatingCode, setGeneratingCode] = useState(false)
  const [quantity, setQuantity] = useState('1')
  const [unit, setUnit] = useState(NONE)
  const [unitCost, setUnitCost] = useState('')
  const [location, setLocation] = useState('')
  const codeRequestRef = useRef(0)

  const titleSuggestions = useMemo(
    () =>
      [...new Set(master.stockTitles.filter(Boolean))].sort((a, b) =>
        a.localeCompare(b)
      ),
    [master.stockTitles]
  )

  function reset() {
    setItemName('')
    setAccountCode('')
    setQuantity('1')
    setUnit(NONE)
    setUnitCost('')
    setLocation('')
    setError('')
  }

  async function previewAccountCode() {
    const requestId = ++codeRequestRef.current
    setGeneratingCode(true)
    const res = await generateStockAccountCode().catch(() => ({
      error: 'Could not reach the server — try again.',
    }))
    if (requestId !== codeRequestRef.current) return
    setGeneratingCode(false)
    if ('error' in res) {
      setError(res.error)
      return
    }
    setAccountCode(res.code)
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      reset()
      void previewAccountCode()
    } else {
      codeRequestRef.current += 1
      setGeneratingCode(false)
      reset()
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')

    const name = itemName.trim()
    if (!name) {
      setError('Stock title is required.')
      return
    }
    const qty = Number(quantity)
    if (!Number.isInteger(qty) || qty < 0) {
      setError('Quantity must be a whole number of zero or more.')
      return
    }
    const cost = unitCost.trim() === '' ? null : Number(unitCost)
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) {
      setError('Unit cost must be zero or more.')
      return
    }

    startTransition(async () => {
      const res = await saveInventoryItem({
        item_name: name,
        account_code: accountCode,
        quantity: qty,
        unit: unit === NONE ? '' : unit,
        unit_cost: cost,
        location,
      })
      if (res.success) {
        toast.success('Stock added', {
          description: `${name} is now in the ledger.`,
          duration: 2000,
          closeButton: true,
        })
        reset()
        setOpen(false)
        onSaved?.()
      } else {
        const msg = res.error ?? 'Failed to add the stock item.'
        setError(msg)
        toast.error('Could not add stock', {
          description: msg,
          duration: 3000,
          closeButton: true,
        })
      }
    })
  }

  return (
    <>
      <Button
        type="button"
        onClick={() => handleOpenChange(true)}
        className={cn('h-8 gap-1.5 rounded-[4px] px-3 text-xs font-semibold', triggerClassName)}
      >
        <Plus size={14} aria-hidden="true" />
        Add stock
      </Button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="bg-white sm:max-w-lg dark:bg-white">
          <DialogHeader>
            <DialogTitle>Add stock</DialogTitle>
            <DialogDescription>
              Record stock already on hand. Delivered items still enter the
              ledger automatically once their inspection passes.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="grid gap-4">
            <Field
              label="Stock title"
              required
              hint={
                master.loaded && titleSuggestions.length === 0
                  ? 'No active stock titles — ask your Super Admin to add them in Master Data.'
                  : 'Stock titles come from Super Admin → Master Data → Stock titles.'
              }
            >
              <Select value={itemName} onValueChange={setItemName}>
                <SelectTrigger className="h-9 w-full" aria-label="Stock title">
                  <SelectValue placeholder="Select stock title" />
                </SelectTrigger>
                <SelectContent>
                  {titleSuggestions.map((title) => (
                    <SelectItem key={title} value={title}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Quantity" required>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                />
              </Field>
              <Field label="Unit">
                <Select value={unit} onValueChange={setUnit}>
                  <SelectTrigger className="h-9 w-full">
                    <SelectValue placeholder="Select unit" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>No unit</SelectItem>
                    {master.units.map((u) => (
                      <SelectItem key={u} value={u}>
                        {u}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field
              label="Account code"
              hint="Generated automatically, same STK-xxxx-xxxx format as deliveries."
            >
              <div className="flex items-center gap-2">
                <Input
                  value={
                    generatingCode
                      ? 'Generating…'
                      : accountCode || 'Will be generated on save'
                  }
                  readOnly
                  aria-label="Generated account code"
                  className="h-9 flex-1 bg-navy-50 font-mono text-xs tracking-wide"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void previewAccountCode()}
                  disabled={generatingCode}
                  className="h-9 shrink-0 gap-1.5 rounded-md px-3 text-xs font-semibold"
                  aria-label="Generate another account code"
                >
                  <RefreshCw
                    size={13}
                    aria-hidden="true"
                    className={cn(generatingCode && 'animate-spin')}
                  />
                  New code
                </Button>
              </div>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Location">
                <Input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="e.g. Supply Office"
                  maxLength={160}
                />
              </Field>
              <Field label="Unit cost (PHP)">
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={unitCost}
                  onChange={(e) => setUnitCost(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
            </div>

            {error ? (
              <p className="rounded-md bg-red-50 px-3 py-2 text-xs font-medium text-red-700" role="alert">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={pending}
                className="h-8 rounded-[4px] px-3.5 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={pending}
                className="h-8 rounded-[4px] px-3.5 text-xs font-semibold"
              >
                {pending ? 'Adding…' : 'Add stock'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
