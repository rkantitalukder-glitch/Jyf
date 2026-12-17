package com.example.data

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import com.example.model.VaultRecord
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

@Entity(tableName = "vault_records")
data class VaultRecordEntity(
  @PrimaryKey(autoGenerate = true) val id: Long = 0L,
  val email: String,
  val password: String,
  val country: String,
  val dialCode: String,
  val phone: String,
  val twoFactorStatus: String,
  val twoFactorSecret: String,
  val deviceName: String,
  val emailDeletedStatus: String,
  val status: String,
  val error: String,
  val timestamp: String,
  val macUsed: String,
) {
  fun toDomain(): VaultRecord =
    VaultRecord(
      id = id,
      email = email,
      password = password,
      country = country,
      dialCode = dialCode,
      phone = phone,
      twoFactorStatus = twoFactorStatus,
      twoFactorSecret = twoFactorSecret,
      deviceName = deviceName,
      emailDeletedStatus = emailDeletedStatus,
      status = status,
      error = error,
      timestamp = timestamp,
      macUsed = macUsed,
    )

  companion object {
    fun fromDomain(r: VaultRecord): VaultRecordEntity =
      VaultRecordEntity(
        id = r.id,
        email = r.email,
        password = r.password,
        country = r.country,
        dialCode = r.dialCode,
        phone = r.phone,
        twoFactorStatus = r.twoFactorStatus,
        twoFactorSecret = r.twoFactorSecret,
        deviceName = r.deviceName,
        emailDeletedStatus = r.emailDeletedStatus,
        status = r.status,
        error = r.error,
        timestamp = r.timestamp,
        macUsed = r.macUsed,
      )
  }
}

@Entity(tableName = "blacklisted_fingerprints")
data class BlacklistedFingerprintEntity(
  @PrimaryKey val signatureKey: String,
  val macAddress: String,
  val deviceId: String,
  val createdAtMs: Long,
)

@Dao
interface VaultDao {
  @Query("SELECT * FROM vault_records ORDER BY id ASC")
  fun observeAll(): Flow<List<VaultRecordEntity>>

  @Query("SELECT * FROM vault_records ORDER BY id ASC")
  suspend fun getAll(): List<VaultRecordEntity>

  @Insert(onConflict = OnConflictStrategy.REPLACE)
  suspend fun insert(entity: VaultRecordEntity): Long

  @Query("DELETE FROM vault_records")
  suspend fun deleteAll()
}

@Dao
interface BlacklistDao {
  @Query("SELECT signatureKey FROM blacklisted_fingerprints")
  suspend fun getAllSignatures(): List<String>

  @Query("SELECT macAddress FROM blacklisted_fingerprints")
  suspend fun getAllMacs(): List<String>

  @Query("SELECT deviceId FROM blacklisted_fingerprints")
  suspend fun getAllDeviceIds(): List<String>

  @Insert(onConflict = OnConflictStrategy.IGNORE)
  suspend fun insert(entity: BlacklistedFingerprintEntity)

  @Query("SELECT COUNT(*) FROM blacklisted_fingerprints")
  suspend fun count(): Int
}

@Database(
  entities = [VaultRecordEntity::class, BlacklistedFingerprintEntity::class],
  version = 1,
  exportSchema = false,
)
abstract class VaultDatabase : RoomDatabase() {
  abstract fun vaultDao(): VaultDao
  abstract fun blacklistDao(): BlacklistDao

  companion object {
    @Volatile private var INSTANCE: VaultDatabase? = null

    fun getInstance(context: Context): VaultDatabase {
      return INSTANCE
        ?: synchronized(this) {
          INSTANCE
            ?: Room.databaseBuilder(
              context.applicationContext,
              VaultDatabase::class.java,
              "metatask_vault.db",
            )
              .fallbackToDestructiveMigration(dropAllTables = true)
              .build()
              .also { INSTANCE = it }
        }
    }
  }
}

fun Flow<List<VaultRecordEntity>>.mapToDomain(): Flow<List<VaultRecord>> =
  map { list -> list.map { it.toDomain() } }
