import { router, usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { useStaff } from '@/state/Staff';

/**
 * La deschiderea aplicației, proprietarul și frizerii cu sesiune salvată ajung direct în calendarul lor;
 * clienții rămân pe prima pagină. Doar o dată, la pornire, și doar dacă aplicația a pornit pe prima pagină
 * (o notificare sau un link care deschide alt ecran are întâietate). „Înapoi” sau Meniu → aplicația clienților
 * duce pe prima pagină.
 */
export function StaffStart() {
  const { staff, staffReady, staffPending } = useStaff();
  const path = usePathname();
  const done = useRef(false);
  const started = useRef(Date.now());
  useEffect(() => {
    if (done.current || !staffReady || staffPending) return;
    done.current = true;
    // Fără cont de echipă, pornire din alt ecran sau sesiune venită târziu (omul umblă deja prin aplicație): nu-l mutăm.
    if (!staff || path !== '/' || Date.now() - started.current > 20_000) return;
    router.push('/staff/calendar');
  }, [staff, staffReady, staffPending, path]);
  return null;
}
