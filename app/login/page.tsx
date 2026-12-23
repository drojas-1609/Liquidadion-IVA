import styles from "./login.module.css";
import { LoginForm } from "./login-form";

/** El formulario viaja en el HTML inicial: los gestores de claves del teléfono buscan los campos al cargar la página. */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  return (
    <main className={styles.login}>
      <div className={styles.cover} aria-hidden="true" />
      <div className={styles.access}>
        <LoginForm next={typeof next === "string" ? next : "/"} />
      </div>
    </main>
  );
}
