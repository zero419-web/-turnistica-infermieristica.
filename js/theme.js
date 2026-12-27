/* Chiaro/scuro: preferenza salvata su questo dispositivo. Caricato nel <head> per evitare lampi. */
(() => {
    const root = document.documentElement;
    let theme = 'light';
    try { if (localStorage.getItem('pa_turni_theme') === 'dark') theme = 'dark'; } catch (_) {}
    const apply = () => {
        root.dataset.theme = theme;
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121416' : '#0d6efd');
        const btn = document.getElementById('TU-btn-theme');
        if (btn) btn.textContent = theme === 'dark' ? '☀️ Chiaro' : '🌙 Scuro';
    };
    apply();
    document.addEventListener('DOMContentLoaded', () => {
        apply();
        document.getElementById('TU-btn-theme')?.addEventListener('click', () => {
            theme = theme === 'dark' ? 'light' : 'dark';
            try { localStorage.setItem('pa_turni_theme', theme); } catch (_) {}
            apply();
        });
    });
})();
