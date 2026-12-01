'use client'

import { usePathname } from "next/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/personnel/PageHeader";
import { DeliveryTable } from "./delivery-table";
import { portalFromPathname } from "@/lib/portal-path";
import styles from "../dashboard/page.module.css";
import ui from "@/components/personnel/personnel-ui.module.css";

export default function PersonnelDeliveriesPage() {
  const readOnly = portalFromPathname(usePathname()) === "super-admin";

  return (
    <section className={ui.page}>
      <PageHeader title="Deliveries" />

      <Card className={styles.panel}>
        <DeliveryTable readOnly={readOnly} />
      </Card>
    </section>
  );
}
