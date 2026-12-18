import React from 'react';
import { motion } from 'framer-motion';

type IconPreset = 'default' | 'spin' | 'send' | 'pulse' | 'wiggle';

interface AnimatedIconButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  preset?: IconPreset;
  active?: boolean;
  children: React.ReactNode;
}

const iconHoverVariants: Record<IconPreset, object> = {
  default: { scale: 1.08 },
  spin: { rotate: 90, transition: { type: 'spring', stiffness: 300, damping: 20 } },
  send: { x: 2, y: -2, scale: 1.06 },
  pulse: { scale: 1.1 },
  wiggle: { rotate: [0, -10, 10, -6, 0], transition: { duration: 0.35 } },
};

export function AnimatedIconButton({
  preset = 'default',
  active = false,
  className = '',
  children,
  ...props
}: AnimatedIconButtonProps) {
  return (
    <motion.button
      whileHover="hover"
      whileTap={{ scale: 0.92 }}
      transition={{ type: 'spring', stiffness: 450, damping: 28 }}
      className={`relative inline-flex items-center justify-center rounded-lg p-2 transition-colors ${className}`}
      {...(props as any)}
    >
      {active && preset === 'pulse' && (
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-lg border border-current"
          initial={{ opacity: 0.6, scale: 0.95 }}
          animate={{ opacity: 0, scale: 1.45 }}
          transition={{ duration: 1.2, repeat: Infinity, ease: 'easeOut' }}
        />
      )}
      <motion.span
        className="inline-flex items-center justify-center"
        variants={{ hover: iconHoverVariants[preset] }}
      >
        {children}
      </motion.span>
    </motion.button>
  );
}
