// Adapted from shadcn/ui (MIT): https://ui.shadcn.com/docs/components/skeleton
import { cn } from "@/lib/utils"

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "bg-accent animate-pulse rounded-md motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  )
}

export { Skeleton }
