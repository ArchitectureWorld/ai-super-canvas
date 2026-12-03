import styles from '@/components/server-session-workspace.module.css';

export default function SessionAlphaLoading() {
  return (
    <main className={styles.entryPage}>
      <section className={styles.entryCard} role="status">
        <p className={styles.eyebrow}>SERVER SESSION</p>
        <h1 className={styles.entryTitle}>正在加载会话</h1>
      </section>
    </main>
  );
}
