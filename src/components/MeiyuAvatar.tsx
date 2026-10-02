import { memo } from "react";

export const MeiyuAvatar = memo(function MeiyuAvatar({
  className = "",
  alt = "",
  priority = false
}: {
  className?: string;
  alt?: string;
  priority?: boolean;
}) {
  return (
    <picture className={`meiyu-avatar-picture ${className}`}>
      <source type="image/webp" srcSet="/assets/meiyu/ai-avatar.webp" />
      <img
        src="/assets/meiyu/ai-avatar.png"
        alt={alt}
        width={600}
        height={600}
        fetchPriority={priority ? "high" : undefined}
        decoding={priority ? undefined : "async"}
      />
    </picture>
  );
});
