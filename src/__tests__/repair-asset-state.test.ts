import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { assetStateForRepair } from '../lib/repair-asset-state'

describe('assetStateForRepair', () => {
  it('takes an item out of service while a ticket is open', () => {
    assert.deepEqual(
      assetStateForRepair({ status: 'pending', assetStatus: 'in use' }),
      { status: 'maintenance', condition: 'unserviceable' }
    )
    assert.deepEqual(
      assetStateForRepair({ status: 'in_progress', assetStatus: 'available' }),
      { status: 'maintenance', condition: 'unserviceable' }
    )
  })

  it('returns a completed item to service', () => {
    assert.deepEqual(
      assetStateForRepair({ status: 'completed', assetStatus: 'maintenance' }),
      { status: 'available', condition: 'serviceable' }
    )
  })

  it('restores "in use" when the item still has a holder', () => {
    assert.deepEqual(
      assetStateForRepair({
        status: 'completed',
        assetStatus: 'maintenance',
        assignedTo: 'employee-1',
      }),
      { status: 'in use', condition: 'serviceable' }
    )
  })

  it('keeps the item out of service while another ticket is open', () => {
    assert.equal(
      assetStateForRepair({
        status: 'completed',
        assetStatus: 'maintenance',
        otherOpenTickets: 1,
      }),
      null
    )
  })

  it('never resurrects a disposed record', () => {
    assert.equal(
      assetStateForRepair({ status: 'in_progress', assetStatus: 'disposed' }),
      null
    )
    assert.equal(
      assetStateForRepair({ status: 'completed', assetStatus: 'retired' }),
      null
    )
  })

  it('ignores unknown ticket states', () => {
    assert.equal(assetStateForRepair({ status: 'cancelled' }), null)
  })
})
