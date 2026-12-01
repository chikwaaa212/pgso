'use client'

import { useState } from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import { OAuthButton } from '../oauth-button'
import type { SelfRegisterRole } from '../oauth'
import { Card } from '@/components/ui/card'
import styles from '../login/page.module.css'

const ROLE_OPTIONS: { value: SelfRegisterRole; title: string; hint: string }[] = [
  { value: 'employee', title: 'Employee', hint: 'File requests & track issuances' },
  { value: 'pgso_personnel', title: 'PGSO Personnel', hint: 'Manage assets, deliveries & issuances' },
]

function RolePicker({
  role,
  onChange,
}: {
  role: SelfRegisterRole
  onChange: (r: SelfRegisterRole) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Account type"
      style={{
        display: 'grid',
        gap: '0.5rem',
        gridTemplateColumns: '1fr 1fr',
        marginBottom: '1rem',
      }}
    >
      {ROLE_OPTIONS.map((opt) => {
        const selected = role === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            style={{
              textAlign: 'left',
              borderRadius: '0.5rem',
              border: selected ? '2px solid var(--color-yellow-500)' : '1px solid var(--color-navy-300)',
              background: selected ? 'rgba(245, 197, 2, 0.08)' : 'transparent',
              padding: '0.625rem 0.75rem',
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'block', fontWeight: 700, fontSize: '0.875rem' }}>{opt.title}</span>
            <span style={{ display: 'block', fontSize: '0.75rem', opacity: 0.75 }}>{opt.hint}</span>
          </button>
        )
      })}
    </div>
  )
}

export default function SignupPage() {
  const [role, setRole] = useState<SelfRegisterRole>('employee')

  return (
    <motion.div
      className={styles.pageWrapper}
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: 'easeOut' }}
    >
      <Card className={styles.card}>
        <div className={styles.header}>
          <h1 className={styles.title}>Create your account</h1>
          <p className={styles.description}>
            Pick your account type, then continue with Google. A Super Admin reviews
            and approves your account before you can sign in.
          </p>
        </div>

        <RolePicker role={role} onChange={setRole} />

        <OAuthButton mode="signup" role={role} hideDivider />

        <p style={{ fontSize: '0.75rem', opacity: 0.75, textAlign: 'center' }}>
          Your account waits for Super Admin approval after signing up.
        </p>

        <p className={styles.footerText}>
          Already have an account?{' '}
          <Link href="/login" className={styles.link}>
            Sign in
          </Link>
        </p>
      </Card>
    </motion.div>
  )
}
