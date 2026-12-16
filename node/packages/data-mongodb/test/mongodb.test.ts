import { MongoClient } from 'mongodb'
import mongoose from 'mongoose'
import { afterAll } from 'vitest'
import { describeStores } from '../../../test-support/stores.js'
import { createOutboxIndexes, mongoDatabase, mongoInbox, mongoOutbox } from '../src/index.js'

const { MONGODB_URL } = process.env
let client: MongoClient | undefined
afterAll(async () => {
  await client?.close()
  await mongoose.disconnect()
})

// The application writes with Mongoose, on the session of the unit of work.
const Order = mongoose.model('Order', new mongoose.Schema({ value: String }))

describeStores(
  'MongoDB, with a Mongoose model',
  async () => {
    if (!client) {
      await mongoose.connect(MONGODB_URL!, { dbName: 'tars' })
      client = mongoose.connection.getClient() as unknown as MongoClient
    }
    const db = client.db('tars')
    for (const name of ['tars_outbox_message', 'tars_inbox_message', 'orders']) await db.collection(name).deleteMany({})
    await createOutboxIndexes(db)
    await Order.createCollection()
    const database = mongoDatabase(client, db)
    return {
      unitOfWork: database.unitOfWork,
      outbox: mongoOutbox(database),
      inbox: mongoInbox(database),
      // Mongoose pins its own mongodb (~7.9), so its ClientSession type is another copy of the same class.
      write: async (value) => void (await Order.create([{ value }], { session: database.unitOfWork.transaction() as never })),
      written: async () => (await Order.find()).map((o) => o.value!),
    }
  },
  { skip: !MONGODB_URL },
)
