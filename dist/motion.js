'use strict';

(() => {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const animated = new Set();
  const ease = 'cubic-bezier(.22,1,.36,1)';
  function enter(element, delay = 0) {
    if (!element || reducedMotion.matches) return;
    const animation = element.animate([
      { opacity: 0, transform: 'translateY(24px)' },
      { opacity: 1, transform: 'translateY(0)' }
    ], { duration: 650, delay, easing: ease, fill: 'backwards' });
    animated.add(animation);
    animation.finished.finally(() => animated.delete(animation)).catch(() => {});
  }
  enter(document.querySelector('.hero-copy'));
  enter(document.querySelector('.hero-visual'), 100);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          enter(entry.target);
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: .12 });
    document.querySelectorAll('.section-heading, .about-portrait, .featured-project, .contact-inner').forEach(element => observer.observe(element));
    reducedMotion.addEventListener('change', () => {
      if (reducedMotion.matches) {
        observer.disconnect();
        animated.forEach(animation => animation.finish());
      }
    });
  }
})();
