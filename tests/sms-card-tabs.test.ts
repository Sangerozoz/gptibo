import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { smsCards } from '../worker/sms-cards.ts'
import type { Env } from '../worker/platform.ts'

test('card tabs partition banned, revoked and expired cards before pagination', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE sms_cards(id,prefix,suffix,country,status,state,expires_at,created_at,order_id,ciphertext);
    CREATE TABLE orders(sms_card_id,sms_card_state,id,created_at);
    INSERT INTO orders VALUES ('revoked','banned','old',0);
    INSERT INTO sms_cards VALUES
      ('normal','A','AA','MX','available','disabled',NULL,1,NULL,'x'),
      ('active','B','BB','GB','locked','enabled',NULL,2,NULL,'x'),
      ('done','C','CC','MX','used','enabled',NULL,3,NULL,'x'),
      ('revoked','D','DD','MX','available','enabled',NULL,4,NULL,'x'),
      ('expired','E','EE','GB','used','enabled',1,5,NULL,'x'),
      ('banned','F','FF','GB','locked','banned',NULL,6,NULL,'x')`)
  for (let i = 0; i < 19; i++)
    db.prepare(
      "INSERT INTO sms_cards VALUES (?,'G','GG','MX','available','enabled',1,7,NULL,'x')",
    ).run(i)
  const env = {
    INTEREST_DB: {
      prepare(sql: string) {
        const stmt = db.prepare(sql)
        return {
          bind: (...args: string[]) => ({
            first: () => stmt.get(...args),
            all: () => ({ results: stmt.all(...args) }),
          }),
        }
      },
    },
  } as unknown as Env
  const list = async (status: string) =>
    (
      await smsCards(
        new Request('http://localhost/api/admin/sms-cards?status=' + status),
        env,
      )
    ).json()
  for (const [status, id] of Object.entries({
    available: 'normal',
    locked: 'active',
    used: 'done',
  })) {
    const result = await list(status)
    assert.equal(result.total, 1)
    assert.equal(result.cards[0].id, id)
  }
  const first = await list('banned')
  const second = await list('banned&page=2')
  assert.equal(first.total, 22)
  assert.equal(first.cards.length, 20)
  assert.equal(second.cards.length, 2)
  assert.ok([...first.cards, ...second.cards].every((c) => !c.copyable))
  assert.equal((await list('banned&country=GB')).total, 2)
  assert.equal((await list('banned&q=DD')).cards[0].id, 'revoked')
  db.close()
})
