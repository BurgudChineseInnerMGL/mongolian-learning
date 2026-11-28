<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { getWordDetail } from '@/api/words'

const route = useRoute()
const id = Number(route.params.id)

const { data, isLoading } = useQuery({
  queryKey: ['word', id],
  queryFn: () => getWordDetail(id),
})
</script>

<template>
  <!-- 页面内容已清空，在此开始编写 -->
  <div></div>
</template>
