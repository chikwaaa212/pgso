import { PrismaClient } from '@prisma/client'
import { config } from 'dotenv'
import { resolve } from 'path'
import { randomAccountCode } from '../src/lib/account-code'

config({ path: resolve(process.cwd(), '.env.local') })

const prisma = new PrismaClient()

/**
 * Seeds 100 stock rows for the `/personnel/stocks` ledger.
 *
 * Rows are created with `delivery_kind = 'manual'` — the same shape the
 * "Add stock" dialog writes — so they show up immediately without needing a
 * delivery + passed inspection. Re-running the script is safe: an existing
 * `(item_name, unit)` row is topped up instead of duplicated.
 */

type StockSeed = {
  name: string
  category: string
  unit: string
  unit_cost: number
}

const CATALOGS: Record<string, { unit: string; items: Array<[string, number]> }> = {
  'Office Supplies': {
    unit: 'ream',
    items: [
      ['Bond Paper A4 70gsm', 235],
      ['Bond Paper Legal 70gsm', 265],
      ['Bond Paper Letter 80gsm', 250],
      ['Ballpoint Pen Black', 12],
      ['Ballpoint Pen Blue', 12],
      ['Pencil No. 2', 8],
      ['Permanent Marker Black', 28],
      ['Whiteboard Marker Blue', 32],
      ['Correction Tape', 45],
      ['Stapler Standard', 185],
      ['Staple Wire No. 35', 22],
      ['Paper Clip 33mm', 15],
      ['Binder Clip 25mm', 18],
      ['Folder Legal', 14],
      ['Envelope Long', 7],
      ['Record Book 300 Pages', 95],
      ['Sticky Notes 3x3', 38],
      ['Scotch Tape 24mm', 26],
      ['Scissors 8 inch', 75],
      ['Glue Stick 21g', 42],
    ],
  },
  'Janitorial Supplies': {
    unit: 'bottle',
    items: [
      ['Liquid Hand Soap 500ml', 68],
      ['Dishwashing Liquid 1L', 95],
      ['Toilet Bowl Cleaner 1L', 88],
      ['Multi-Surface Cleaner 1L', 105],
      ['Glass Cleaner 500ml', 92],
      ['Disinfectant Spray 500ml', 185],
      ['Bleach 1L', 48],
      ['Floor Wax 1L', 165],
      ['Laundry Powder 1kg', 135],
      ['Fabric Conditioner 1L', 120],
      ['Trash Bag Large', 22],
      ['Trash Bag Medium', 16],
      ['Broom Soft', 85],
      ['Dust Pan Plastic', 55],
      ['Mop Head Cotton', 110],
      ['Mop Handle Aluminum', 145],
      ['Sponge Scrubber', 18],
      ['Rubber Gloves Large', 65],
      ['Air Freshener 300ml', 78],
      ['Hand Sanitizer 500ml', 145],
    ],
  },
  'Medical Supplies': {
    unit: 'box',
    items: [
      ['Surgical Face Mask 50s', 145],
      ['Nitrile Gloves Medium 100s', 520],
      ['Nitrile Gloves Large 100s', 520],
      ['Cotton Balls 100g', 85],
      ['Cotton Swabs 100s', 45],
      ['Sterile Gauze 4x4 100s', 260],
      ['Adhesive Bandage 100s', 120],
      ['Medical Tape 1 inch', 55],
      ['Antiseptic Solution 250ml', 95],
      ['Isopropyl Alcohol 70% 500ml', 88],
      ['Hydrogen Peroxide 250ml', 62],
      ['Digital Thermometer', 285],
      ['Blood Pressure Monitor', 1850],
      ['Pulse Oximeter', 950],
      ['Disposable Syringe 5ml 100s', 340],
      ['Elastic Bandage 4 inch', 75],
      ['Ice Pack Reusable', 110],
      ['First Aid Kit Box', 1250],
      ['Oral Rehydration Salt 10s', 65],
      ['Safety Goggles', 145],
    ],
  },
  'ICT Supplies': {
    unit: 'piece',
    items: [
      ['USB Flash Drive 32GB', 285],
      ['USB Flash Drive 64GB', 420],
      ['External Hard Drive 1TB', 2850],
      ['Wireless Mouse', 450],
      ['Wired Keyboard', 380],
      ['USB-C Cable 1m', 195],
      ['HDMI Cable 2m', 245],
      ['Ethernet Cable Cat6 3m', 165],
      ['Power Strip 6 Outlet', 495],
      ['Surge Protector 4 Outlet', 385],
      ['Toner Cartridge Black', 2450],
      ['Ink Cartridge Black', 680],
      ['Ink Cartridge Color', 750],
      ['CD-R 50s', 320],
      ['DVD-R 50s', 420],
      ['Webcam HD', 1250],
      ['Laptop Stand Adjustable', 890],
      ['Keyboard Cover', 120],
      ['Cable Organizer Set', 85],
      ['Laptop Sleeve 14 inch', 450],
    ],
  },
  'Fuel & Lubricants': {
    unit: 'liter',
    items: [
      ['Diesel Fuel', 58],
      ['Unleaded Gasoline', 62],
      ['Engine Oil 15W-40', 285],
      ['Engine Oil 5W-30', 340],
      ['Gear Oil 80W-90', 310],
      ['Brake Fluid DOT 3', 185],
      ['Power Steering Fluid', 210],
      ['Coolant Antifreeze 1L', 195],
      ['Windshield Washer Fluid', 95],
      ['Grease Multi-Purpose 1kg', 320],
      ['Hydraulic Oil 1L', 275],
      ['Transmission Fluid 1L', 260],
      ['Two-Stroke Oil 1L', 240],
      ['Diesel Exhaust Fluid 1L', 150],
      ['Chain Lubricant Spray', 185],
      ['WD-40 Spray 400ml', 265],
      ['Rust Remover 500ml', 175],
      ['Carburetor Cleaner', 195],
      ['Fuel Injector Cleaner', 225],
      ['Oil Filter Cleaner', 145],
    ],
  },
}

const LOCATIONS = [
  'Main Stockroom',
  'Warehouse A',
  'Warehouse B',
  'Records Room',
  'Motorpool Storage',
]

function buildSeeds(): StockSeed[] {
  const seeds: StockSeed[] = []
  for (const [category, { unit, items }] of Object.entries(CATALOGS)) {
    for (const [name, unitCost] of items) {
      seeds.push({ name, category, unit, unit_cost: unitCost })
    }
  }
  return seeds
}

/** Deterministic pseudo-random in a range so re-runs produce the same sizes. */
function spread(index: number, min: number, max: number): number {
  const value = Math.sin(index + 1) * 10_000
  const fraction = value - Math.floor(value)
  return Math.round(min + fraction * (max - min))
}

async function allocateCode(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = randomAccountCode('stock')
    const taken = await prisma.inventoryItem.findFirst({
      where: { account_code: candidate },
      select: { id: true },
    })
    if (!taken) return candidate
  }
  throw new Error('Could not allocate a unique STK account code')
}

async function main() {
  const seeds = buildSeeds()
  if (seeds.length !== 100) {
    throw new Error(`Expected 100 seed rows, built ${seeds.length}`)
  }

  let created = 0
  let updated = 0

  for (let i = 0; i < seeds.length; i += 1) {
    const seed = seeds[i]
    const quantity = spread(i, 40, 400)
    const reorderThreshold = spread(i + 50, 10, 60)
    const unit = seed.unit
    const location = LOCATIONS[i % LOCATIONS.length]
    const unitCost = seed.unit_cost
    const totalCost = unitCost * quantity

    const existing = await prisma.inventoryItem.findFirst({
      where: { item_name: { equals: seed.name, mode: 'insensitive' }, unit },
      select: { id: true, delivery_kind: true, account_code: true },
    })

    if (existing) {
      await prisma.inventoryItem.update({
        where: { id: existing.id },
        data: {
          quantity,
          unit_cost: unitCost,
          total_cost: totalCost,
          reorder_threshold: reorderThreshold,
          location,
          category: seed.category,
          ...(existing.delivery_kind ? {} : { delivery_kind: 'manual' }),
          ...(existing.account_code ? {} : { account_code: await allocateCode() }),
          updated_at: new Date(),
        },
      })
      updated += 1
    } else {
      await prisma.inventoryItem.create({
        data: {
          item_name: seed.name,
          category: seed.category,
          account_code: await allocateCode(),
          delivery_kind: 'manual',
          quantity,
          unit,
          unit_cost: unitCost,
          total_cost: totalCost,
          reorder_threshold: reorderThreshold,
          location,
        },
      })
      created += 1
    }
  }

  const total = await prisma.inventoryItem.count()
  console.log(
    `inventory: ${created} created, ${updated} updated (${seeds.length} seeded rows, ${total} total)`
  )
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('Stocks seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
