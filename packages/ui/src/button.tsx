import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx } from 'clsx';
import type { ComponentProps } from 'react';
import { twMerge } from 'tailwind-merge';

export const buttonVariants = cva('button shrink-0', {
  variants: { variant: { default: '', primary: 'primary', icon: 'icon-button' } },
  defaultVariants: { variant: 'default' },
});

export function Button({ asChild = false, variant, className, type, ...props }: ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const style = twMerge(clsx(buttonVariants({ variant }), className));
  if (asChild) return <Slot className={style} {...props} />;
  return <button type={type ?? 'button'} className={style} {...props} />;
}
