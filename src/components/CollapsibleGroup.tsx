import { useState, useEffect, type ReactNode } from 'react';

interface CollapsibleGroupProps {
  title: string;
  defaultOpen?: boolean;
  forceOpen?: boolean; // controlled from outside
  headerRight?: ReactNode;
  children: ReactNode;
  onToggle?: (open: boolean) => void;
}

export function CollapsibleGroup({ title, defaultOpen = true, forceOpen, headerRight, children, onToggle }: CollapsibleGroupProps) {
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (forceOpen !== undefined) setOpen(forceOpen);
  }, [forceOpen]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    onToggle?.(next);
  };

  return (
    <div className={`control-group ${open ? '' : 'collapsed'}`}>
      <div className="collapsible-header" onClick={toggle}>
        <h3>
          <span className={`collapse-arrow ${open ? 'open' : ''}`}>&#9656;</span>
          {title}
        </h3>
        {headerRight && <div onClick={(e) => e.stopPropagation()}>{headerRight}</div>}
      </div>
      {open && children}
    </div>
  );
}
